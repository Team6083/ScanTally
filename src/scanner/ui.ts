import { t } from './i18n';
import type { FeedbackKind, JobStatus } from './types';

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing element #${id}`);
  return found as T;
}

export interface RecentDisplayItem {
  id: string;
  label: string;
  qtyLabel: string;
  voided: boolean;
  /** Set on an unknown scan the user can still give a SKU to; tapping the row calls it. */
  onTap?: () => void;
}

const banner = () => el('banner');
const jobNameEl = () => el('job-name');
const jobStatusEl = () => el('job-status');
const syncTextEl = () => el('sync-text');
const offlineBadgeEl = () => el('offline-badge');
const feedbackPanelEl = () => el('feedback-panel');
const feedbackLabelEl = () => el('feedback-label');
const feedbackSkuEl = () => el('feedback-sku');
const feedbackDetailEl = () => el('feedback-detail');
const qtyPendingEl = () => el('qty-pending');
const qtyPendingTextEl = () => el('qty-pending-text');
const recentListEl = () => el<HTMLOListElement>('recent-list');
const undoButtonEl = () => el<HTMLButtonElement>('undo-button');
const editQtyButtonEl = () => el<HTMLButtonElement>('edit-qty-button');
const qtyOverlayTitleEl = () => el('qty-overlay-title');
const scanInputEl = () => el<HTMLInputElement>('scan-input');
const fullscreenMessageEl = () => el('fullscreen-message');
const fullscreenMessageTextEl = () => el('fullscreen-message-text');

export function setBanner(jobName: string, status: JobStatus): void {
  jobNameEl().textContent = jobName;
  jobStatusEl().textContent = t(`scanner.status.${status}`);
  const b = banner();
  b.classList.remove('status-open', 'status-paused', 'status-closed');
  b.classList.add(`status-${status}`);
}

export function setSyncIndicator(pendingCount: number, online: boolean, failedCount = 0): void {
  const base = pendingCount > 0 ? t('scanner.sync.pending', { count: pendingCount }) : t('scanner.sync.allSynced');
  syncTextEl().textContent = failedCount > 0 ? t('scanner.sync.withFailed', { base, failed: failedCount }) : base;
  offlineBadgeEl().classList.toggle('hidden', online);
}

const FEEDBACK_CLASSES = ['neutral', 'known', 'unknown', 'rejected', 'warning'];

export function showFeedback(kind: FeedbackKind, label: string, sku: string, detail: string): void {
  const panel = feedbackPanelEl();
  panel.classList.remove(...FEEDBACK_CLASSES);
  panel.classList.add(kind === 'queued' ? 'neutral' : kind);
  feedbackLabelEl().textContent = label;
  feedbackSkuEl().textContent = sku;
  feedbackDetailEl().textContent = detail;
  setEnterSkuButton(false);
}

/** The "Enter SKU" button under an unknown-barcode feedback. */
export function setEnterSkuButton(visible: boolean): void {
  el('enter-sku-button').classList.toggle('hidden', !visible);
}

/** The location bar under the banner (location jobs only): the current location, or a prompt to scan one. */
export function setLocationBar(enabled: boolean, location: string | null): void {
  const bar = el('location-bar');
  bar.classList.toggle('hidden', !enabled);
  bar.classList.toggle('missing', location === null);
  bar.textContent = location === null ? t('scanner.location.missing') : t('scanner.location.current', { location });
}

/** Qty and Edit qty only exist for jobs with quantity input. */
export function setQuantityControlsVisible(visible: boolean): void {
  el('qty-button').classList.toggle('hidden', !visible);
  el('edit-qty-button').classList.toggle('hidden', !visible);
}

export function setQtyPending(value: number | null): void {
  qtyPendingEl().classList.toggle('hidden', value === null);
  qtyPendingTextEl().textContent = value === null ? '' : t('scanner.qtyPending.label', { value });
}

export function renderRecentList(items: RecentDisplayItem[]): void {
  const list = recentListEl();
  list.textContent = '';
  for (const item of items) {
    const li = document.createElement('li');
    li.className = item.voided ? 'voided' : '';
    const onTap = item.onTap;
    if (onTap) {
      li.classList.add('recent-item-action');
      li.setAttribute('role', 'button');
      li.tabIndex = 0;
      li.addEventListener('click', onTap);
      li.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onTap();
        }
      });
    }
    const label = document.createElement('span');
    label.className = 'recent-item-barcode';
    label.textContent = item.label;
    const qty = document.createElement('span');
    qty.className = 'recent-item-qty';
    qty.textContent = item.qtyLabel;
    li.append(label, qty);
    list.append(li);
  }
}

export function setUndoButtonState(confirming: boolean, enabled: boolean): void {
  const btn = undoButtonEl();
  btn.disabled = !enabled;
  btn.classList.toggle('confirming', confirming);
  btn.textContent = confirming ? t('scanner.toolbar.undoConfirm') : t('scanner.toolbar.undo');
}

export function setEditQtyButtonEnabled(enabled: boolean): void {
  editQtyButtonEl().disabled = !enabled;
}

const VALUE_MARK = '\u0000';

/** Renders a translated "Label: {value}" template with the value in <strong>, wherever the translation places it. */
function setLabelWithStrongValue(target: HTMLElement, template: string, value: string): void {
  const [before = '', after = ''] = template.split(VALUE_MARK);
  const strong = document.createElement('strong');
  strong.textContent = value;
  target.textContent = '';
  target.append(before, strong, after);
}

export function setScanMode(enterOnly: boolean): void {
  setLabelWithStrongValue(
    el('menu-scan-mode'),
    t('scanner.menu.scanMode', { value: VALUE_MARK }),
    enterOnly ? t('scanner.menu.modeEnter') : t('scanner.menu.modePause'),
  );
  // Nothing to reset while already in Pause mode.
  (el('menu-reset-detection') as HTMLButtonElement).disabled = !enterOnly;
}

export function setFailedCount(count: number): void {
  setLabelWithStrongValue(el('menu-failed-count'), t('scanner.menu.failedCount', { value: VALUE_MARK }), String(count));
  for (const id of ['menu-retry-failed', 'menu-copy-failed', 'menu-download-failed']) {
    (el(id) as HTMLButtonElement).disabled = count === 0;
  }
}

/** Last-resort way to get the failed scans out: a read-only, pre-selected textarea in the menu. */
export function showFailedText(json: string): void {
  const area = el<HTMLTextAreaElement>('menu-failed-text');
  area.value = json;
  area.classList.remove('hidden');
  area.focus();
  area.select();
}

export function setQtyOverlayTitle(text: string): void {
  qtyOverlayTitleEl().textContent = text;
}

export function focusScanInput(): void {
  const input = scanInputEl();
  input.value = '';
  // readonly-then-release trick: Android decides whether to show the soft keyboard at focus
  // time, so a field that's readonly when focus() is called stays keyboard-free even after we
  // remove readonly a moment later. inputmode="none" also suppresses the soft keyboard, but on
  // some Android Chrome builds it silently blocks hardware/wedge-scanner keystrokes too, so we
  // don't use it.
  input.setAttribute('readonly', 'readonly');
  input.focus();
  setTimeout(() => input.removeAttribute('readonly'), 100);
}

export function showOverlay(id: string): void {
  el(id).classList.remove('hidden');
}

export function hideOverlay(id: string): void {
  el(id).classList.add('hidden');
}

export function showFullScreenMessage(text: string): void {
  fullscreenMessageTextEl().textContent = text;
  fullscreenMessageEl().classList.remove('hidden');
}
