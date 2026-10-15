import { uuidV4 } from './uuid';

const DEVICE_ID_KEY = 'st_device_id';
const SCANNER_NAME_KEY = 'st_scanner_name';
const ENTER_SUFFIX_KEY = 'st_enter_suffix';

/** Per-device identity, shared across jobs on this device (spec: "Name is stored per device"). */
export function getOrCreateDeviceId(): string {
  const existing = localStorage.getItem(DEVICE_ID_KEY);
  if (existing) return existing;
  const id = uuidV4();
  localStorage.setItem(DEVICE_ID_KEY, id);
  return id;
}

export function getScannerName(): string | null {
  return localStorage.getItem(SCANNER_NAME_KEY);
}

export function setScannerName(name: string): void {
  localStorage.setItem(SCANNER_NAME_KEY, name);
}

// Kept in memory too so detection still works for the session when localStorage throws.
let enterSuffixMemo = false;

/** True once this device has delivered a barcode terminated by Enter; the pause fallback is then off. */
export function hasEnterSuffix(): boolean {
  if (enterSuffixMemo) return true;
  try {
    return localStorage.getItem(ENTER_SUFFIX_KEY) === '1';
  } catch (e) {
    void e;
    return false; // storage unavailable: behave as "flag not set" (Pause mode)
  }
}

export function setEnterSuffix(detected: boolean): void {
  enterSuffixMemo = detected;
  try {
    if (detected) localStorage.setItem(ENTER_SUFFIX_KEY, '1');
    else localStorage.removeItem(ENTER_SUFFIX_KEY);
  } catch (e) {
    void e;
    // Storage full/disabled: the in-memory flag still covers this session.
  }
}
