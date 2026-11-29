import { ApiError, postMapping } from './api';
import { t } from './i18n';
import { buildSku, findSkuFormat, sanitizeFieldValue, SKU_FORMATS } from '../shared/skuFormats';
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
}

/**
 * The "Enter SKU" overlay: pick a vendor, fill the boxes of that vendor's SKU format, and save the
 * barcode -> SKU pair as a job mapping. Needs the network; nothing is queued offline.
 */
export class SkuEntryOverlay {
  private readonly overlay = el('sku-overlay');
  private readonly barcodeEl = el('sku-barcode');
  private readonly vendorsEl = el('sku-vendors');
  private readonly formatEl = el('sku-format');
  private readonly previewEl = el('sku-preview');
  private readonly errorEl = el('sku-error');
  private readonly saveButton = el<HTMLButtonElement>('sku-save');
  private readonly cancelButton = el<HTMLButtonElement>('sku-cancel');

  private barcode = '';
  private format: SkuFormat = SKU_FORMATS[0]!;
  private inputs: HTMLInputElement[] = [];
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
    this.barcodeEl.textContent = t('scanner.skuEntry.barcode', { barcode });
    this.setError('');
    this.setSaving(false);
    this.overlay.classList.remove('hidden');
    this.selectFormat(findSkuFormat(loadVendor()) ?? SKU_FORMATS[0]!);
  }

  /** Closes without saving (also used when the session ends). */
  hide(): void {
    this.overlay.classList.add('hidden');
  }

  private close(): void {
    if (this.saving) return;
    this.hide();
    this.callbacks.onClosed();
  }

  private renderVendors(): void {
    this.vendorsEl.textContent = '';
    for (const format of SKU_FORMATS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = format.id === this.format.id ? 'sku-vendor selected' : 'sku-vendor';
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-checked', format.id === this.format.id ? 'true' : 'false');
      button.textContent = vendorLabel(format);
      button.addEventListener('click', () => {
        if (this.saving || format.id === this.format.id) return;
        saveVendor(format.id);
        this.selectFormat(format);
      });
      this.vendorsEl.append(button);
    }
  }

  private selectFormat(format: SkuFormat): void {
    this.format = format;
    this.renderVendors();
    this.renderFields();
    this.setError('');
    this.updatePreview();
    if (this.inputs[0]) this.inputs[0].focus();
  }

  private renderFields(): void {
    this.formatEl.textContent = '';
    this.inputs = [];
    for (const segment of this.format.segments) {
      if (segment.kind === 'literal') {
        const span = document.createElement('span');
        span.className = 'sku-literal';
        span.textContent = segment.text;
        this.formatEl.append(span);
        continue;
      }
      if (segment.prefix) {
        const span = document.createElement('span');
        span.className = 'sku-literal';
        span.textContent = segment.prefix;
        this.formatEl.append(span);
      }
      this.formatEl.append(this.createInput(segment, this.inputs.length));
    }
  }

  private createInput(field: SkuField, index: number): HTMLInputElement {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = field.charset === 'any' ? 'sku-field sku-field-wide' : 'sku-field';
    input.autocomplete = 'off';
    input.setAttribute('autocapitalize', field.charset === 'alnum' ? 'characters' : 'off');
    input.setAttribute('autocorrect', 'off');
    input.spellcheck = false;
    input.placeholder = field.placeholder;
    input.maxLength = field.maxLength;
    if (field.charset === 'digits') {
      input.setAttribute('inputmode', 'numeric');
      input.setAttribute('pattern', '[0-9]*');
    }
    if (field.charset !== 'any') input.size = Math.max(field.placeholder.length, Math.min(field.maxLength, 6)) + 1;
    input.setAttribute('aria-label', field.placeholder);

    input.addEventListener('input', () => {
      const clean = sanitizeFieldValue(field, input.value);
      if (clean !== input.value) input.value = clean;
      input.classList.remove('invalid');
      this.setError('');
      this.updatePreview();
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

  private updatePreview(): void {
    const built = buildSku(this.format, this.values());
    if (built.ok) this.previewEl.textContent = t('scanner.skuEntry.preview', { sku: built.sku });
    else this.previewEl.textContent = this.format.example ? t('scanner.skuEntry.example', { example: this.format.example }) : '';
  }

  private setError(message: string): void {
    this.errorEl.textContent = message;
    this.errorEl.classList.toggle('hidden', message === '');
  }

  private setSaving(saving: boolean): void {
    this.saving = saving;
    this.saveButton.disabled = saving;
    this.cancelButton.disabled = saving;
    this.saveButton.textContent = saving ? t('scanner.skuEntry.saving') : t('scanner.skuEntry.save');
    for (const input of this.inputs) input.disabled = saving;
  }

  private async save(): Promise<void> {
    if (this.saving) return;
    const built = buildSku(this.format, this.values());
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
      const result = await postMapping(this.token, this.deviceId, this.barcode, built.sku);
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
