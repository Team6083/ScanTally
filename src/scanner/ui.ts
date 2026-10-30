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
const qtyPendingValueEl = () => el('qty-pending-value');
const recentListEl = () => el<HTMLOListElement>('recent-list');
const undoButtonEl = () => el<HTMLButtonElement>('undo-button');
const editQtyButtonEl = () => el<HTMLButtonElement>('edit-qty-button');
const qtyOverlayTitleEl = () => el('qty-overlay-title');
const scanInputEl = () => el<HTMLInputElement>('scan-input');
const fullscreenMessageEl = () => el('fullscreen-message');
const fullscreenMessageTextEl = () => el('fullscreen-message-text');

export function setBanner(jobName: string, status: JobStatus): void {
  jobNameEl().textContent = jobName;
  jobStatusEl().textContent = status;
  const b = banner();
  b.classList.remove('status-open', 'status-paused', 'status-closed');
  b.classList.add(`status-${status}`);
}

export function setSyncIndicator(pendingCount: number, online: boolean, failedCount = 0): void {
  const base = pendingCount > 0 ? `${pendingCount} pending` : 'All synced';
  syncTextEl().textContent = failedCount > 0 ? `${base} · ${failedCount} failed` : base;
  offlineBadgeEl().classList.toggle('hidden', online);
}

const FEEDBACK_CLASSES = ['neutral', 'known', 'unknown', 'rejected'];

export function showFeedback(kind: FeedbackKind, label: string, sku: string, detail: string): void {
  const panel = feedbackPanelEl();
  panel.classList.remove(...FEEDBACK_CLASSES);
  panel.classList.add(kind === 'queued' ? 'neutral' : kind);
  feedbackLabelEl().textContent = label;
  feedbackSkuEl().textContent = sku;
  feedbackDetailEl().textContent = detail;
}

export function setQtyPending(value: number | null): void {
  qtyPendingEl().classList.toggle('hidden', value === null);
  qtyPendingValueEl().textContent = value === null ? '' : String(value);
}

export function renderRecentList(items: RecentDisplayItem[]): void {
  const list = recentListEl();
  list.textContent = '';
  for (const item of items) {
    const li = document.createElement('li');
    li.className = item.voided ? 'voided' : '';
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
  btn.textContent = confirming ? 'Tap to confirm' : 'Undo last';
}

export function setEditQtyButtonEnabled(enabled: boolean): void {
  editQtyButtonEl().disabled = !enabled;
}

export function setScanMode(enterOnly: boolean): void {
  el('menu-scan-mode').textContent = enterOnly ? 'Enter' : 'Pause';
  // Nothing to reset while already in Pause mode.
  (el('menu-reset-detection') as HTMLButtonElement).disabled = !enterOnly;
}

export function setFailedCount(count: number): void {
  el('menu-failed-count').textContent = String(count);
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
