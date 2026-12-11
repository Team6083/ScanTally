import { ApiError, postMapping } from './api';
import { t } from './i18n';
import { buildSku, prefixOptions, sanitizeFieldValue, SKU_FORMATS } from '../shared/skuFormats';
import type { SkuField, SkuFormat } from '../shared/skuFormats';
import type { MappingResponse } from './types';

const VENDOR_KEY = 'st_sku_vendor';

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing element #${id}`);
  return found as T;
}

function loadVendor(): string | null {
  try {
    return localStorage.getItem(VENDOR_KEY);
  } catch (e) {
    void e;
    return null;
  }
}

function saveVendor(id: string): void {
  try {
    localStorage.setItem(VENDOR_KEY, id);
  } catch (e) {
    void e; // remembering the vendor is a convenience only
  }
}

function vendorLabel(format: SkuFormat): string {
  return format.id === 'other' ? t('scanner.skuEntry.other') : format.label;
}

export interface SkuEntryCallbacks {
  onSaved(barcode: string, result: MappingResponse): void;
  onClosed(): void;
  /** The device's current location (location jobs), so the saved mapping's reply reports that location's total. */
  getLocation?(): string | undefined;
}

/**
 * The "Enter SKU" overlay, in two steps so the phone keyboard only comes up once there is something to
 * type: first pick the vendor (no text box, no keyboard), then fill the boxes of that vendor's SKU
 * format and save the barcode -> SKU pair as a job mapping. Needs the network; nothing is queued offline.
 */
export class SkuEntryOverlay {
  private readonly overlay = el('sku-overlay');
  private readonly barcodeEl = el('sku-barcode');
  private readonly vendorsEl = el('sku-vendors');
  private readonly entryEl = el('sku-entry');
  private readonly formatEl = el('sku-format');
  private readonly statusEl = el('sku-status');
  private readonly saveButton = el<HTMLButtonElement>('sku-save');
  private readonly cancelButton = el<HTMLButtonElement>('sku-cancel');

  private barcode = '';
  /** null while the vendor list is showing. */
  private format: SkuFormat | null = null;
  private inputs: HTMLInputElement[] = [];
  /** Chosen prefix per field index (only fields with prefix choices have an entry). */
  private prefixes: (string | undefined)[] = [];
  private sepButtons: HTMLButtonElement[] = [];
  private error = '';
  private saving = false;

  constructor(
    private readonly token: string,
    private readonly deviceId: string,
    private readonly callbacks: SkuEntryCallbacks,
  ) {
    this.saveButton.addEventListener('click', () => void this.save());
    this.cancelButton.addEventListener('click', () => this.close());
  }

  get isOpen(): boolean {
    return !this.overlay.classList.contains('hidden');
  }

  open(barcode: string): void {
    this.barcode = barcode;
    this.barcodeEl.textContent = barcode;
    this.barcodeEl.title = t('scanner.skuEntry.barcode', { barcode });
    this.setSaving(false);
    this.overlay.classList.remove('hidden');
    this.showVendors();
  }

  /** Closes without saving (also used when the session ends). */
  hide(): void {
    this.blurActive();
    this.overlay.classList.add('hidden');
  }

  private close(): void {
    if (this.saving) return;
    this.hide();
    this.callbacks.onClosed();
  }

  private blurActive(): void {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  }

  /** Step 1: a grid of vendors; the last one used is outlined but nothing is focused. */
  private showVendors(): void {
    this.blurActive();
    this.format = null;
    this.inputs = [];
    this.sepButtons = [];
    this.formatEl.textContent = '';
    this.entryEl.classList.add('hidden');
    this.saveButton.classList.add('hidden');
    this.overlay.classList.remove('overlay-top');
    this.vendorsEl.classList.remove('picked');
    this.vendorsEl.setAttribute('role', 'group');
    this.vendorsEl.textContent = '';
    const last = loadVendor();
    for (const format of SKU_FORMATS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = format.id === last ? 'sku-vendor last-used' : 'sku-vendor';
      button.textContent = vendorLabel(format);
      button.addEventListener('click', () => {
        if (this.saving) return;
        saveVendor(format.id);
        this.showEntry(format);
      });
      this.vendorsEl.append(button);
    }
  }

  /** Step 2: the chosen vendor as a chip (tap to go back), the format's boxes, then focus the first. */
  private showEntry(format: SkuFormat): void {
    this.format = format;
    this.prefixes = [];
    this.vendorsEl.classList.add('picked');
    this.vendorsEl.removeAttribute('role');
    this.vendorsEl.textContent = '';
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'sku-vendor selected';
    chip.textContent = `${vendorLabel(format)} \u25BE`;
    chip.setAttribute('aria-label', t('scanner.skuEntry.changeVendor', { vendor: vendorLabel(format) }));
    chip.addEventListener('click', () => {
      if (!this.saving) this.showVendors();
    });
    this.vendorsEl.append(chip);

    this.overlay.classList.add('overlay-top');
    this.entryEl.classList.remove('hidden');
    this.saveButton.classList.remove('hidden');
    this.renderFields(format);
    this.setError('');
    if (this.inputs[0]) this.inputs[0].focus();
  }

  private renderFields(format: SkuFormat): void {
    this.formatEl.textContent = '';
    this.inputs = [];
    this.sepButtons = [];
    for (const segment of format.segments) {
      if (segment.kind === 'literal') {
        this.formatEl.append(this.literal(segment.text));
        continue;
      }
      const index = this.inputs.length;
      const options = prefixOptions(segment);
      if (options.length > 1) this.formatEl.append(this.separatorToggle(options, index));
      else if (segment.prefix) this.formatEl.append(this.literal(segment.prefix));
      this.formatEl.append(this.createInput(segment, index));
    }
  }

  private literal(text: string): HTMLSpanElement {
    const span = document.createElement('span');
    span.className = 'sku-literal';
    span.textContent = text;
    return span;
  }

  /** A small button showing the field's prefix; each tap moves to the next choice (`_` -> `-` -> `_`). */
  private separatorToggle(options: string[], index: number): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sku-sep';
    const show = (sep: string): void => {
      button.textContent = sep;
      button.setAttribute('aria-label', t('scanner.skuEntry.separator', { sep }));
    };
    this.prefixes[index] = options[0];
    show(options[0]!);
    // Keep the keyboard up: don't let the tap move focus off the box being typed in.
    button.addEventListener('mousedown', (e) => e.preventDefault());
    button.addEventListener('click', () => {
      if (this.saving) return;
      const at = options.indexOf(this.prefixes[index] ?? options[0]!);
      const next = options[(at + 1) % options.length]!;
      this.prefixes[index] = next;
      show(next);
      this.setError('');
    });
    this.sepButtons.push(button);
    return button;
  }

  private createInput(field: SkuField, index: number): HTMLInputElement {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = field.charset === 'any' ? 'sku-field sku-field-wide' : 'sku-field';
    input.autocomplete = 'off';
    const caps = field.charset === 'alnum' && !field.keepCase && !field.lowercase;
    input.setAttribute('autocapitalize', caps ? 'characters' : 'off');
    input.setAttribute('autocorrect', 'off');
    input.spellcheck = false;
    input.placeholder = field.placeholder;
    input.maxLength = field.maxLength;
    if (field.charset === 'digits') {
      input.setAttribute('inputmode', 'numeric');
      input.setAttribute('pattern', '[0-9]*');
    }
    if (field.charset !== 'any') input.size = Math.max(field.placeholder.length, Math.min(field.maxLength, 5));
    input.setAttribute('aria-label', field.optional ? t('scanner.skuEntry.optionalField', { field: field.placeholder }) : field.placeholder);

    input.addEventListener('input', () => {
      const clean = sanitizeFieldValue(field, input.value);
      if (clean !== input.value) input.value = clean;
      input.classList.remove('invalid');
      this.setError('');
      // A fixed-length box that is full moves on by itself, like a PIN pad.
      if (field.minLength === field.maxLength && clean.length === field.maxLength) this.focusField(index + 1);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        // Enter only moves on, it never saves: a wedge scan typed into a box by habit ends in Enter,
        // and must not be saved as a SKU. Saving takes a tap on Save.
        e.preventDefault();
        // On the last box it does nothing (focusing Save would let the next scan's Enter press it).
        if (index + 1 < this.inputs.length) this.focusField(index + 1);
      } else if (e.key === 'Backspace' && input.value === '' && index > 0) {
        e.preventDefault();
        this.focusField(index - 1);
      }
    });
    this.inputs.push(input);
    return input;
  }

  private focusField(index: number): void {
    const input = this.inputs[index];
    if (input) {
      input.focus();
      input.select();
    }
  }

  private values(): string[] {
    return this.inputs.map((i) => i.value);
  }

  /** One line under the boxes: the error if there is one, else the SKU being built (or an example). */
  private updateStatus(): void {
    const format = this.format;
    if (!format) return;
    let text = this.error;
    if (!text) {
      const built = buildSku(format, this.values(), this.prefixes);
      if (built.ok) text = t('scanner.skuEntry.preview', { sku: built.sku });
      else text = format.example ? t('scanner.skuEntry.example', { example: format.example }) : '';
    }
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle('error', this.error !== '');
    this.statusEl.setAttribute('role', this.error ? 'alert' : 'status');
  }

  private setError(message: string): void {
    this.error = message;
    this.updateStatus();
  }

  private setSaving(saving: boolean): void {
    this.saving = saving;
    this.saveButton.disabled = saving;
    this.cancelButton.disabled = saving;
    this.saveButton.textContent = saving ? t('scanner.skuEntry.saving') : t('scanner.skuEntry.save');
    for (const input of this.inputs) input.disabled = saving;
    for (const button of this.sepButtons) button.disabled = saving;
    for (const button of Array.from(this.vendorsEl.querySelectorAll('button'))) button.disabled = saving;
  }

  private async save(): Promise<void> {
    if (this.saving || !this.format) return;
    const built = buildSku(this.format, this.values(), this.prefixes);
    if (!built.ok) {
      const bad = this.inputs[built.invalidField];
      if (bad) {
        bad.classList.add('invalid');
        bad.focus();
      }
      this.setError(t('scanner.skuEntry.invalid'));
      return;
    }
    this.setSaving(true);
    try {
      const result = await postMapping(this.token, this.deviceId, this.barcode, built.sku, this.callbacks.getLocation?.());
      this.setSaving(false);
      this.hide();
      this.callbacks.onSaved(this.barcode, result);
    } catch (err) {
      this.setSaving(false);
      this.setError(this.errorMessage(err));
      // The boxes were disabled while saving, which dropped focus; put it back so typing works.
      this.focusField(Math.max(0, this.inputs.length - 1));
    }
  }

  private errorMessage(err: unknown): string {
    if (!(err instanceof ApiError)) return t('scanner.skuEntry.errors.network');
    if (err.code === 'duplicate_mapping') {
      const sku = err.details && typeof err.details.sku === 'string' ? err.details.sku : '?';
      return t('scanner.skuEntry.errors.duplicate', { sku });
    }
    if (err.code === 'already_known') {
      const sku = err.details && typeof err.details.sku === 'string' ? err.details.sku : '?';
      return t('scanner.skuEntry.errors.alreadyKnown', { sku });
    }
    if (err.code === 'not_scanned_by_device') return t('scanner.skuEntry.errors.notScannedHere');
    if (err.code === 'job_not_open') return t('scanner.skuEntry.errors.jobNotOpen');
    if (err.code === 'invalid_barcode' || err.code === 'location_prefix') return t('scanner.skuEntry.errors.notAllowed');
    return t('scanner.skuEntry.errors.generic', { status: err.status });
  }
}
