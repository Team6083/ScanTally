import { ApiError, postSession } from './api';
import { getOrCreateDeviceId, getScannerName, hasEnterSuffix, setEnterSuffix, setScannerName } from './lib/device';
import { getQueue } from './lib/queue';
import type { Queue } from './lib/queue';
import { uuidV4 } from './lib/uuid';
import { playKnownSound, playRejectedSound, playUnknownSound, playWarningSound, unlockAudio } from './lib/audio';
import { vibrateKnown, vibrateRejected, vibrateUnknown, vibrateWarning } from './lib/vibrate';
import { KnownScans, parseLocationCode, scanKey } from './switches';
import type { JobSwitches } from './switches';
import { applyStaticTranslations, initI18n, t } from './i18n';
import { applyEventResult, countedQuantity, findLastUndoableScan, markRequeued, resolveUndoTarget } from './recent';
import type { LocalRecentEntry } from './recent';
import { SyncLoop } from './sync';
import { StatePoller } from './poll';
import { SkuEntryOverlay } from './skuEntry';
import * as ui from './ui';
import type { RecentDisplayItem } from './ui';
import type { EventResult, JobStatus, MappingResponse, QueuedEvent, Resolution, StateResponse } from './types';

const UNDO_CONFIRM_WINDOW_MS = 4000;
const RECENT_MAP_LIMIT = 50;
const SCAN_DEBOUNCE_MS = 100;
const LOCATION_STORAGE_PREFIX = 'scantally.location.';

const DEFAULT_SWITCHES: JobSwitches = {
  normalizeUpcEan: false,
  skuResolution: true,
  locationSwitching: false,
  duplicateWarning: false,
  quantityInput: true,
  locationPrefix: '',
};

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Missing element #${id}`);
  return found as T;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseToken(): string | null {
  const match = /^\/s\/([^/]+)\/?$/.exec(window.location.pathname);
  return match ? decodeURIComponent(match[1]!) : null;
}

class ScannerApp {
  private readonly scanInput = el<HTMLInputElement>('scan-input');
  private readonly qtyButton = el<HTMLButtonElement>('qty-button');
  private readonly editQtyButton = el<HTMLButtonElement>('edit-qty-button');
  private readonly undoButton = el<HTMLButtonElement>('undo-button');
  private readonly menuButton = el<HTMLButtonElement>('menu-button');
  private readonly qtyPendingCancel = el<HTMLButtonElement>('qty-pending-cancel');
  private readonly qtyInput = el<HTMLInputElement>('qty-input');
  private readonly qtyConfirm = el<HTMLButtonElement>('qty-confirm');
  private readonly qtyCancel = el<HTMLButtonElement>('qty-cancel');
  private readonly nameInput = el<HTMLInputElement>('name-input');
  private readonly nameConfirm = el<HTMLButtonElement>('name-confirm');
  private readonly menuChangeName = el<HTMLButtonElement>('menu-change-name');
  private readonly menuClose = el<HTMLButtonElement>('menu-close');
  private readonly menuResetDetection = el<HTMLButtonElement>('menu-reset-detection');
  private readonly menuRetryFailed = el<HTMLButtonElement>('menu-retry-failed');
  private readonly menuCopyFailed = el<HTMLButtonElement>('menu-copy-failed');
  private readonly menuDownloadFailed = el<HTMLButtonElement>('menu-download-failed');
  private readonly enterSkuButton = el<HTMLButtonElement>('enter-sku-button');

  private token = '';
  private deviceId = '';
  private scannerName = '';
  private jobStatus: JobStatus = 'open';
  private queue: Queue | null = null;
  private syncLoop: SyncLoop | null = null;
  private poller: StatePoller | null = null;
  private skuEntry: SkuEntryOverlay | null = null;
  /** Barcode of the unknown scan the feedback panel's "Enter SKU" button is for. */
  private skuTargetBarcode: string | null = null;

  private overlayOpen = false;
  private terminated = false;
  private pendingQuantity: number | null = null;
  private qtyOverlayMode: 'pending' | 'editLast' = 'pending';
  private lastFeedbackEventId: string | null = null;
  private pendingCount = 0;
  private failedCount = 0;
  private online = typeof navigator === 'undefined' || navigator.onLine;

  private undoConfirming = false;
  private undoConfirmTimer: ReturnType<typeof setTimeout> | null = null;
  /** The scan the user was looking at when the Undo confirm window / Edit qty overlay opened. */
  private undoTargetId: string | null = null;
  private editTargetId: string | null = null;
  private scanDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private nameJoinResolve: (() => void) | null = null;
  private nameOverlayForJoin = false;

  private readonly recentMap = new Map<string, LocalRecentEntry>();

  private switches: JobSwitches = DEFAULT_SWITCHES;
  private jobId = '';
  /** The device's current location (location jobs); kept in localStorage per job so a reload keeps it. */
  private currentLocation: string | null = null;
  private readonly knownScans = new KnownScans();
  /** Scans the device already warned about at submit time, so the server verdict does not warn twice. */
  private readonly warnedIds = new Set<string>();

  async init(): Promise<void> {
    initI18n();
    applyStaticTranslations();
    ui.setFailedCount(0);
    const token = parseToken();
    if (!token) {
      ui.showFullScreenMessage(t('scanner.rejectedSession'));
      return;
    }
    this.token = token;
    this.deviceId = getOrCreateDeviceId();
    this.skuEntry = new SkuEntryOverlay(this.token, this.deviceId, {
      onSaved: (barcode, result) => this.onSkuSaved(barcode, result),
      onClosed: () => {
        this.overlayOpen = false;
        ui.focusScanInput();
      },
      getLocation: () => (this.switches.locationSwitching ? (this.currentLocation ?? undefined) : undefined),
    });
    this.wireStaticControls();

    const storedName = getScannerName();
    if (storedName) {
      this.scannerName = storedName;
    } else {
      await new Promise<void>((resolve) => {
        this.nameJoinResolve = resolve;
        this.openNameOverlay('', true);
      });
    }

    await this.startSession();
  }

  private async startSession(): Promise<void> {
    try {
      const session = await this.joinWithRetry();
      this.jobStatus = session.status;
      this.jobId = session.jobId;
      this.currentLocation = this.loadLocation();
      this.applySwitches(session);
      ui.setBanner(session.jobName, session.status);
    } catch {
      ui.showFullScreenMessage(t('scanner.rejectedSession'));
      return;
    }

    this.queue = await getQueue();
    this.syncLoop = new SyncLoop(this.token, this.deviceId, this.queue, {
      onEventResult: (event, result) => this.onEventResult(event, result),
      onPendingCountChange: (count) => {
        this.pendingCount = count;
        ui.setSyncIndicator(this.pendingCount, this.online, this.failedCount);
      },
      onOnlineStateChange: (online) => {
        this.online = online;
        ui.setSyncIndicator(this.pendingCount, this.online, this.failedCount);
      },
      onJobRejected: () => this.onJobRejected(),
      onEventFailed: (event) => {
        const entry = this.recentMap.get(event.id);
        if (entry) {
          entry.status = 'failed';
          this.renderRecent();
          this.updateUndoButton();
        }
      },
      onEventsRequeued: (ids) => {
        markRequeued(this.recentMap, ids);
        this.renderRecent();
        this.updateUndoButton();
      },
      onFailedCountChange: (count) => {
        this.failedCount = count;
        ui.setFailedCount(count);
        ui.setSyncIndicator(this.pendingCount, this.online, this.failedCount);
      },
    });
    this.poller = new StatePoller(this.token, this.deviceId, {
      onState: (state) => this.onState(state),
      onJobRejected: () => this.onJobRejected(),
    });
    this.syncLoop.start();
    this.poller.start();
    ui.focusScanInput();
  }

  private loadLocation(): string | null {
    try {
      return window.localStorage.getItem(LOCATION_STORAGE_PREFIX + this.jobId);
    } catch {
      return null;
    }
  }

  private saveLocation(location: string): void {
    try {
      window.localStorage.setItem(LOCATION_STORAGE_PREFIX + this.jobId, location);
    } catch {
      // Best effort: the location still holds for this page's lifetime.
    }
  }

  /** The server's switches (session, and every poll so a prefix change reaches devices) shape the UI. */
  private applySwitches(next: JobSwitches): void {
    this.switches = {
      normalizeUpcEan: next.normalizeUpcEan,
      skuResolution: next.skuResolution,
      locationSwitching: next.locationSwitching,
      duplicateWarning: next.duplicateWarning,
      quantityInput: next.quantityInput,
      locationPrefix: next.locationPrefix,
    };
    ui.setQuantityControlsVisible(this.switches.quantityInput);
    ui.setLocationBar(this.switches.locationSwitching, this.currentLocation);
  }

  private async joinWithRetry() {
    let backoffMs = 1000;
    for (;;) {
      try {
        return await postSession(this.token, this.deviceId, this.scannerName);
      } catch (err) {
        if (err instanceof ApiError && (err.status === 403 || err.status === 404)) throw err;
        ui.showFeedback('queued', t('scanner.feedback.connecting'), '', '');
        await delay(backoffMs);
        backoffMs = Math.min(backoffMs * 2, 30000);
      }
    }
  }

  private wireStaticControls(): void {
    window.addEventListener('online', () => {
      this.online = true;
      ui.setSyncIndicator(this.pendingCount, this.online, this.failedCount);
    });
    window.addEventListener('offline', () => {
      this.online = false;
      ui.setSyncIndicator(this.pendingCount, this.online, this.failedCount);
    });

    this.scanInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.flushScanInput(true);
        return;
      }
      // Fallback for wedge scanners not configured to send an Enter/CR suffix: treat a pause in
      // keystrokes as end-of-scan. This input is never hand-typed (no visible keyboard), so a
      // short debounce can't misfire on human typing. It is switched off for good on a device
      // that has delivered an Enter-terminated barcode, because a scanner with slow inter-character
      // timing could otherwise split one barcode in two.
      if (hasEnterSuffix()) return;
      if (this.scanDebounceTimer !== null) clearTimeout(this.scanDebounceTimer);
      this.scanDebounceTimer = setTimeout(() => this.flushScanInput(), SCAN_DEBOUNCE_MS);
    });
    this.scanInput.addEventListener('blur', () => {
      if (this.overlayOpen || this.terminated) return;
      setTimeout(() => {
        if (!this.overlayOpen && !this.terminated) ui.focusScanInput();
      }, 0);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && !this.overlayOpen && !this.terminated) ui.focusScanInput();
    });

    this.qtyButton.addEventListener('click', () => {
      if (this.terminated) return;
      this.overlayOpen = true;
      this.qtyOverlayMode = 'pending';
      ui.setQtyOverlayTitle(t('scanner.qtyOverlay.titleNext'));
      this.qtyInput.value = this.pendingQuantity !== null ? String(this.pendingQuantity) : '';
      ui.showOverlay('qty-overlay');
      this.qtyInput.focus();
    });
    this.editQtyButton.addEventListener('click', () => {
      if (this.terminated) return;
      const target = this.findLastUndoableScan();
      if (!target) return;
      if (this.rejectIfJobLocked(target.barcode ?? '')) return;
      this.overlayOpen = true;
      this.qtyOverlayMode = 'editLast';
      this.editTargetId = target.id;
      ui.setQtyOverlayTitle(t('scanner.qtyOverlay.titleEdit', { barcode: target.barcode ?? '' }));
      this.qtyInput.value = String(target.quantity ?? 1);
      ui.showOverlay('qty-overlay');
      this.qtyInput.focus();
    });
    this.qtyInput.addEventListener('input', () => {
      this.qtyInput.value = this.qtyInput.value.replace(/[^0-9]/g, '').slice(0, 4);
    });
    this.qtyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.confirmQty();
      }
    });
    this.qtyConfirm.addEventListener('click', () => this.confirmQty());
    this.qtyCancel.addEventListener('click', () => this.closeQtyOverlay());
    this.qtyPendingCancel.addEventListener('click', () => {
      this.pendingQuantity = null;
      ui.setQtyPending(null);
      ui.focusScanInput();
    });

    this.nameConfirm.addEventListener('click', () => this.confirmNameOverlay());
    this.nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.confirmNameOverlay();
      }
    });

    this.menuButton.addEventListener('click', () => {
      if (this.terminated) return;
      this.overlayOpen = true;
      ui.setScanMode(hasEnterSuffix());
      ui.showOverlay('menu-overlay');
    });
    this.menuResetDetection.addEventListener('click', () => {
      setEnterSuffix(false);
      // Drop stale input and any pending pause flush so the next scan starts clean.
      if (this.scanDebounceTimer !== null) {
        clearTimeout(this.scanDebounceTimer);
        this.scanDebounceTimer = null;
      }
      this.scanInput.value = '';
      ui.setScanMode(false);
    });
    this.menuRetryFailed.addEventListener('click', () => void this.syncLoop?.retryFailed());
    this.menuCopyFailed.addEventListener('click', () => void this.copyFailed());
    this.menuDownloadFailed.addEventListener('click', () => void this.downloadFailed());
    this.menuClose.addEventListener('click', () => {
      ui.hideOverlay('menu-overlay');
      this.overlayOpen = false;
      ui.focusScanInput();
    });
    this.menuChangeName.addEventListener('click', () => {
      ui.hideOverlay('menu-overlay');
      this.openNameOverlay(this.scannerName, false);
    });

    this.undoButton.addEventListener('click', () => this.onUndoClick());
    this.enterSkuButton.addEventListener('click', () => {
      if (this.skuTargetBarcode) this.openSkuEntry(this.skuTargetBarcode);
    });
  }

  private openSkuEntry(barcode: string): void {
    if (this.terminated || !this.skuEntry) return;
    if (this.rejectIfJobLocked(barcode)) return;
    this.overlayOpen = true;
    this.skuEntry.open(barcode);
  }

  /** The barcode now has a job mapping: show it as known and relabel this device's earlier scans of it. */
  private onSkuSaved(barcode: string, result: MappingResponse): void {
    this.overlayOpen = false;
    const resolution: Resolution = result.resolution && result.resolution.sku
      ? result.resolution
      : { sku: result.sku, name: null, unknownReason: null };
    for (const entry of this.recentMap.values()) {
      if (entry.kind !== 'scan' || entry.barcode !== barcode) continue;
      if (entry.status !== 'inserted' && entry.status !== 'duplicate') continue;
      entry.resolution = resolution;
      entry.skuTotal = result.skuTotal;
    }
    if (this.skuTargetBarcode === barcode) this.skuTargetBarcode = null;
    ui.showFeedback(
      'known',
      t('scanner.skuEntry.saved'),
      resolution.name ? `${resolution.sku ?? result.sku} ${resolution.name}` : (resolution.sku ?? result.sku),
      result.skuTotal != null ? t('scanner.feedback.unknownDetail', { total: result.skuTotal }) : barcode,
    );
    playKnownSound();
    vibrateKnown();
    this.renderRecent();
    ui.focusScanInput();
  }

  private openNameOverlay(prefill: string, forJoin: boolean): void {
    this.overlayOpen = true;
    this.nameOverlayForJoin = forJoin;
    this.nameInput.value = prefill;
    ui.showOverlay('name-overlay');
    this.nameInput.focus();
  }

  private confirmNameOverlay(): void {
    const name = this.nameInput.value.trim();
    if (name.length < 1 || name.length > 40) return;
    setScannerName(name);
    this.scannerName = name;
    ui.hideOverlay('name-overlay');
    this.overlayOpen = false;
    if (this.nameOverlayForJoin && this.nameJoinResolve) {
      const resolve = this.nameJoinResolve;
      this.nameJoinResolve = null;
      resolve();
    } else {
      ui.focusScanInput();
    }
  }

  private confirmQty(): void {
    const n = parseInt(this.qtyInput.value, 10);
    if (Number.isFinite(n) && n >= 1 && n <= 9999) {
      if (this.qtyOverlayMode === 'editLast') {
        this.editLastQuantity(n);
      } else {
        this.pendingQuantity = n;
        ui.setQtyPending(n);
      }
    }
    this.closeQtyOverlay();
  }

  private closeQtyOverlay(): void {
    this.editTargetId = null;
    ui.hideOverlay('qty-overlay');
    this.overlayOpen = false;
    ui.focusScanInput();
  }

  private flushScanInput(viaEnter = false): void {
    if (this.scanDebounceTimer !== null) {
      clearTimeout(this.scanDebounceTimer);
      this.scanDebounceTimer = null;
    }
    const raw = this.scanInput.value;
    this.scanInput.value = '';
    const barcode = raw.trim();
    if (!barcode) return;
    this.submitScan(barcode);
    // After submitting so a storage failure can never cost the scan.
    if (viaEnter && !hasEnterSuffix()) {
      try {
        setEnterSuffix(true);
      } catch (e) {
        void e;
        // Detection is best-effort; stay in Pause mode.
      }
    }
  }

  /** Scans, undo, and qty edits are all blocked once a job is paused/closed — if new scans can't
   * land, history shouldn't be editable from the scanner page either; past that point corrections
   * belong in the console's audited, admin-only Corrections flow. */
  private rejectIfJobLocked(barcodeForFeedback: string): boolean {
    if (this.jobStatus !== 'paused' && this.jobStatus !== 'closed') return false;
    ui.showFeedback(
      'rejected',
      this.jobStatus === 'paused' ? t('scanner.feedback.jobPaused') : t('scanner.feedback.jobClosed'),
      barcodeForFeedback,
      '',
    );
    playRejectedSound();
    vibrateRejected();
    ui.focusScanInput();
    return true;
  }

  private submitScan(barcode: string): void {
    if (this.terminated || !this.queue || !this.syncLoop) return;
    unlockAudio();

    // Location codes only move the device's current location; they are never sent to the server, and
    // work while the job is paused or closed. The pending quantity survives them.
    if (this.switches.locationSwitching) {
      const location = parseLocationCode(barcode, this.switches.locationPrefix);
      if (location !== null) {
        this.currentLocation = location;
        this.saveLocation(location);
        ui.setLocationBar(true, location);
        ui.showFeedback('known', t('scanner.feedback.locationSet'), location, '');
        playKnownSound();
        vibrateKnown();
        ui.focusScanInput();
        return;
      }
    }
    if (this.rejectIfJobLocked(barcode)) return;
    if (this.switches.locationSwitching && this.currentLocation === null) {
      ui.showFeedback('rejected', t('scanner.feedback.locationRequired'), barcode, '');
      playRejectedSound();
      vibrateRejected();
      ui.focusScanInput();
      return;
    }

    const id = uuidV4();
    const now = new Date().toISOString();
    const quantity = this.switches.quantityInput ? (this.pendingQuantity ?? 1) : 1;
    const location = this.switches.locationSwitching ? this.currentLocation : null;
    const key = this.switches.duplicateWarning ? scanKey(barcode, this.switches.normalizeUpcEan) : null;
    const knownDuplicate = key !== null && this.knownScans.has(key);
    if (key !== null) this.knownScans.add(id, key);

    this.recentMap.set(id, {
      id,
      kind: 'scan',
      barcode,
      quantity,
      clientScannedAt: now,
      status: 'queued',
      resolution: null,
      skuTotal: null,
      voided: false,
      location,
    });
    this.trimRecentMap();
    this.lastFeedbackEventId = id;
    this.pendingQuantity = null;
    ui.setQtyPending(null);
    if (knownDuplicate) {
      this.warnedIds.add(id);
      this.showAlreadyScanned(barcode, location);
    } else {
      ui.showFeedback('queued', t('scanner.feedback.queued'), barcode, '');
    }
    this.renderRecent();
    this.updateUndoButton();

    const queued: QueuedEvent = { id, token: this.token, kind: 'scan', barcode, quantity, clientScannedAt: now, enqueuedAt: now };
    if (location !== null) queued.location = location;
    void this.queue.enqueue(queued).then(() => this.syncLoop?.notifyNewItem());
    ui.focusScanInput();
  }

  private onUndoClick(): void {
    if (this.terminated) return;
    if (!this.undoConfirming) {
      const target = this.findLastUndoableScan();
      if (!target) return;
      if (this.rejectIfJobLocked(target.barcode ?? '')) return;
      this.undoConfirming = true;
      this.undoTargetId = target.id;
      ui.setUndoButtonState(true, true);
      this.undoConfirmTimer = setTimeout(() => {
        this.undoConfirming = false;
        this.undoTargetId = null;
        this.updateUndoButton();
      }, UNDO_CONFIRM_WINDOW_MS);
      return;
    }
    if (this.undoConfirmTimer !== null) clearTimeout(this.undoConfirmTimer);
    this.undoConfirming = false;
    const targetId = this.undoTargetId;
    this.undoTargetId = null;
    this.performUndo(targetId);
  }

  private findLastUndoableScan(): LocalRecentEntry | null {
    return findLastUndoableScan(this.recentMap.values());
  }

  /** Cancels an Undo / Edit qty whose captured scan can no longer be undone (never picks another scan). */
  private rejectUnavailableTarget(barcode: string): void {
    ui.showFeedback('rejected', t('scanner.feedback.targetUnavailable'), barcode, '');
    playRejectedSound();
    vibrateRejected();
    this.updateUndoButton();
    ui.focusScanInput();
  }

  private performUndo(targetId: string | null): void {
    const target = resolveUndoTarget(this.recentMap, targetId);
    ui.setUndoButtonState(false, false);
    if (!this.queue || !this.syncLoop) return;
    if (!target) {
      this.rejectUnavailableTarget(targetId !== null ? (this.recentMap.get(targetId)?.barcode ?? '') : '');
      return;
    }
    if (this.rejectIfJobLocked(target.barcode ?? '')) return;
    unlockAudio();
    target.voided = true;
    this.knownScans.remove(target.id);
    // The panel may still show this scan (e.g. an "Already scanned" warning), and its server result
    // may not have arrived yet: replace it now and stop that result from bringing the old verdict back.
    if (this.lastFeedbackEventId === target.id) this.lastFeedbackEventId = null;
    ui.showFeedback('queued', t('scanner.feedback.undone'), target.barcode ?? '', '');

    const id = uuidV4();
    const now = new Date().toISOString();
    this.recentMap.set(id, {
      id,
      kind: 'void',
      barcode: target.barcode,
      quantity: null,
      clientScannedAt: now,
      status: 'queued',
      resolution: null,
      skuTotal: null,
      voided: false,
    });
    this.trimRecentMap();
    this.renderRecent();

    const queued: QueuedEvent = {
      id,
      token: this.token,
      kind: 'void',
      voidsEventId: target.id,
      clientScannedAt: now,
      enqueuedAt: now,
    };
    void this.queue.enqueue(queued).then(() => this.syncLoop?.notifyNewItem());
    this.updateUndoButton();
  }

  /** Edits the last scan's quantity by voiding it and re-submitting the same barcode with the
   * new quantity — scan_events are append-only, so this is how a correction becomes visible in
   * the event history instead of silently rewriting a row. */
  private editLastQuantity(newQty: number): void {
    const targetId = this.editTargetId;
    this.editTargetId = null;
    const target = resolveUndoTarget(this.recentMap, targetId);
    if (!this.queue || !this.syncLoop) return;
    if (!target) {
      this.rejectUnavailableTarget(targetId !== null ? (this.recentMap.get(targetId)?.barcode ?? '') : '');
      return;
    }
    if (this.rejectIfJobLocked(target.barcode ?? '')) return;
    unlockAudio();
    target.voided = true;
    this.knownScans.remove(target.id);

    const groupId = uuidV4();
    const voidId = uuidV4();
    const voidNow = new Date().toISOString();
    this.recentMap.set(voidId, {
      id: voidId,
      kind: 'void',
      barcode: target.barcode,
      quantity: null,
      clientScannedAt: voidNow,
      status: 'queued',
      resolution: null,
      skuTotal: null,
      voided: false,
    });

    const scanId = uuidV4();
    const scanNow = new Date().toISOString();
    this.recentMap.set(scanId, {
      id: scanId,
      kind: 'scan',
      barcode: target.barcode,
      quantity: newQty,
      clientScannedAt: scanNow,
      status: 'queued',
      resolution: null,
      skuTotal: null,
      voided: false,
      location: target.location,
    });
    const editKey = this.switches.duplicateWarning && target.barcode ? scanKey(target.barcode, this.switches.normalizeUpcEan) : null;
    if (editKey !== null) this.knownScans.add(scanId, editKey);
    this.lastFeedbackEventId = scanId;

    this.trimRecentMap();
    ui.showFeedback('queued', t('scanner.feedback.queued'), target.barcode ?? '', '');
    this.renderRecent();
    this.updateUndoButton();

    const voidEvent: QueuedEvent = {
      id: voidId,
      token: this.token,
      kind: 'void',
      voidsEventId: target.id,
      groupId,
      clientScannedAt: voidNow,
      enqueuedAt: scanNow,
    };
    const scanEvent: QueuedEvent = {
      id: scanId,
      token: this.token,
      kind: 'scan',
      barcode: target.barcode ?? '',
      quantity: newQty,
      groupId,
      clientScannedAt: scanNow,
      enqueuedAt: scanNow,
    };
    if (target.location) scanEvent.location = target.location;
    // One write for both events: they must reach the server together or not at all.
    void this.queue.enqueueMany([voidEvent, scanEvent]).then(() => this.syncLoop?.notifyNewItem());
  }

  private updateUndoButton(): void {
    const jobLocked = this.jobStatus === 'paused' || this.jobStatus === 'closed';
    const canUndo = !jobLocked && !!this.findLastUndoableScan();
    // While the confirm window is open, the second tap acts on the captured scan, so keep the button
    // usable as long as that scan is still undoable, even if a newer scan has failed meanwhile.
    const canConfirm = !jobLocked && !!resolveUndoTarget(this.recentMap, this.undoTargetId);
    ui.setUndoButtonState(this.undoConfirming, this.undoConfirming ? canConfirm : canUndo);
    ui.setEditQtyButtonEnabled(canUndo);
  }

  private onEventResult(event: QueuedEvent, result: EventResult): void {
    const entry = this.recentMap.get(event.id);
    // Also drops the strike-through of a rejected void and restores it when a retried void is stored.
    applyEventResult(this.recentMap, event, result);
    if (result.result === 'rejected') this.knownScans.remove(event.id);
    if (event.id === this.lastFeedbackEventId && entry) {
      this.applyFeedback(entry);
      this.lastFeedbackEventId = null;
    }
    this.renderRecent();
    this.updateUndoButton();
  }

  private onState(state: StateResponse): void {
    this.jobStatus = state.status;
    this.applySwitches(state);
    ui.setBanner(state.jobName, state.status);
    if (state.status !== 'open') ui.setEnterSkuButton(false);

    for (const e of state.recentEvents) {
      // A local undo whose void has not reached the server yet: the poll does not know about it, so
      // keep the scan voided (a rejected void already cleared this flag in applyEventResult).
      const voided = e.voided || this.recentMap.get(e.id)?.voided === true;
      if (e.kind === 'scan' && this.switches.duplicateWarning) {
        const key = e.barcode ? scanKey(e.barcode, this.switches.normalizeUpcEan) : null;
        if (key !== null && !voided) this.knownScans.add(e.id, key);
        else this.knownScans.remove(e.id);
      }
      this.recentMap.set(e.id, {
        id: e.id,
        kind: e.kind,
        barcode: e.barcode,
        quantity: e.quantity,
        clientScannedAt: e.clientScannedAt,
        status: 'inserted',
        resolution: e.resolution,
        skuTotal: e.skuTotal,
        effectiveQuantity: e.effectiveQuantity ?? null,
        voided,
        location: e.location,
      });
      if (e.id === this.lastFeedbackEventId) {
        this.applyFeedback(this.recentMap.get(e.id)!);
        this.lastFeedbackEventId = null;
      }
    }
    this.trimRecentMap();
    this.renderRecent();
    this.updateUndoButton();
  }

  private async failedJson(): Promise<string> {
    const failed = this.queue ? await this.queue.listFailed(this.token) : [];
    return JSON.stringify(failed, null, 2);
  }

  private async copyFailed(): Promise<void> {
    const json = await this.failedJson();
    let copied: boolean;
    try {
      await navigator.clipboard.writeText(json);
      copied = true;
    } catch {
      copied = this.execCopy(json);
    }
    if (copied) ui.showFeedback('queued', t('scanner.feedback.copiedFailed'), '', '');
    else ui.showFailedText(json);
  }

  /** Old WebViews (and plain http) have no navigator.clipboard: select a hidden textarea and execCommand. */
  private execCopy(text: string): boolean {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok: boolean;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }

  /**
   * A blob download is often a silent no-op in old WebViews and cannot be confirmed, so the JSON is
   * also shown in a read-only textarea in the menu for manual copying.
   */
  private async downloadFailed(): Promise<void> {
    const json = await this.failedJson();
    ui.showFailedText(json);
    try {
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `scantally-failed-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      // the textarea above is the fallback
    }
  }

  private onJobRejected(): void {
    this.terminated = true;
    ui.hideOverlay('qty-overlay');
    ui.hideOverlay('name-overlay');
    ui.hideOverlay('menu-overlay');
    this.skuEntry?.hide();
    ui.showFullScreenMessage(t('scanner.rejectedSession'));
  }

  private applyFeedback(entry: LocalRecentEntry): void {
    if (entry.kind === 'void') return;
    if (entry.status === 'rejected') {
      ui.showFeedback('rejected', t('scanner.feedback.rejected'), entry.barcode ?? '', '');
      playRejectedSound();
      vibrateRejected();
      return;
    }
    if (this.warnedIds.has(entry.id)) return; // already warned at submit time
    if (entry.alreadyScanned && this.switches.duplicateWarning) {
      this.showAlreadyScanned(entry.barcode ?? '', entry.location ?? null);
      return;
    }
    if (!this.switches.skuResolution) {
      ui.showFeedback(
        'known',
        entry.location ? t('scanner.feedback.scannedAt', { location: entry.location }) : t('scanner.feedback.scanned'),
        entry.barcode ?? '',
        entry.skuTotal == null
          ? ''
          : countedQuantity(entry) !== (entry.quantity ?? 1)
            ? t('scanner.feedback.barcodeQtyDetail', { qty: countedQuantity(entry), total: entry.skuTotal })
            : t('scanner.feedback.barcodeDetail', { total: entry.skuTotal }),
      );
      playKnownSound();
      vibrateKnown();
      return;
    }
    const r = entry.resolution;
    if (!r || !r.sku) {
      ui.showFeedback(
        'unknown',
        t('scanner.feedback.unknownBarcode'),
        entry.barcode ?? '',
        entry.skuTotal != null ? t('scanner.feedback.unknownDetail', { total: entry.skuTotal }) : '',
      );
      playUnknownSound();
      vibrateUnknown();
      if (entry.barcode && this.jobStatus === 'open' && this.switches.skuResolution) {
        this.skuTargetBarcode = entry.barcode;
        ui.setEnterSkuButton(true);
      }
      return;
    }
    ui.showFeedback(
      'known',
      r.name || r.sku,
      r.sku,
      t('scanner.feedback.knownDetail', { qty: countedQuantity(entry), total: entry.skuTotal ?? 0 }),
    );
    playKnownSound();
    vibrateKnown();
  }

  private showAlreadyScanned(barcode: string, location: string | null): void {
    ui.showFeedback(
      'warning',
      t('scanner.feedback.alreadyScanned'),
      location ? `${barcode} · ${location}` : barcode,
      t('scanner.feedback.alreadyScannedHint'),
    );
    playWarningSound();
    vibrateWarning();
  }

  private trimRecentMap(): void {
    if (this.recentMap.size <= RECENT_MAP_LIMIT) return;
    const sorted = [...this.recentMap.values()].sort((a, b) => a.clientScannedAt.localeCompare(b.clientScannedAt));
    for (const entry of sorted.slice(0, this.recentMap.size - RECENT_MAP_LIMIT)) {
      this.recentMap.delete(entry.id);
    }
  }

  private renderRecent(): void {
    const items: RecentDisplayItem[] = [...this.recentMap.values()]
      .sort((a, b) => b.clientScannedAt.localeCompare(a.clientScannedAt))
      .slice(0, 10)
      .map((e) => this.formatDisplayItem(e));
    ui.renderRecentList(items);
  }

  private formatDisplayItem(e: LocalRecentEntry): RecentDisplayItem {
    let label: string;
    let onTap: (() => void) | undefined;
    if (e.kind === 'void') {
      label = t('scanner.recent.void', { barcode: e.barcode ?? '' });
    } else if (e.status === 'queued') {
      label = t('scanner.recent.queued', { barcode: e.barcode ?? '' });
    } else if (e.status === 'failed') {
      label = t('scanner.recent.failed', { barcode: e.barcode ?? '' });
    } else if (e.status === 'rejected') {
      label = t('scanner.recent.rejected', { barcode: e.barcode ?? '' });
    } else if (!this.switches.skuResolution) {
      label = e.barcode ?? '';
    } else if (e.resolution && e.resolution.sku) {
      label = e.resolution.name ? `${e.resolution.sku} ${e.resolution.name}` : e.resolution.sku;
    } else if (e.barcode && !e.voided && this.jobStatus === 'open') {
      const barcode = e.barcode;
      label = t('scanner.recent.unknownAction', { barcode });
      onTap = () => this.openSkuEntry(barcode);
    } else {
      label = t('scanner.recent.unknown', { barcode: e.barcode ?? '' });
    }
    const qtyLabel = e.kind === 'scan' && e.quantity ? `×${e.quantity}` : '';
    return { id: e.id, label, qtyLabel, voided: e.voided, onTap };
  }
}

export function startScannerApp(): void {
  const app = new ScannerApp();
  void app.init();
}
