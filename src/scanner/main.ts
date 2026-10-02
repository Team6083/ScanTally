import { startScannerApp } from './app';

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startScannerApp);
} else {
  startScannerApp();
}
