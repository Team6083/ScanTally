import { uuidV4 } from './uuid';

const DEVICE_ID_KEY = 'st_device_id';
const SCANNER_NAME_KEY = 'st_scanner_name';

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
