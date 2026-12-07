export type PrusaTarget = 'easyprint' | 'prusaslicer';
export const PRUSA_IMPORT_URL = 'https://slicer.printables.com/import';
export const PRUSA_MAX_FILE_SIZE = 100_000_000;

type ImportResult = { easyprint_url: string; prusaslicer_url: string };

export function canOpenPrusaSlicer(userAgent = navigator.userAgent, maxTouchPoints = navigator.maxTouchPoints): boolean {
  if (/Android|iPhone|iPad|iPod/i.test(userAgent)) return false;
  if (/Macintosh/i.test(userAgent) && maxTouchPoints > 1) return false;
  return /Windows|Macintosh|Linux|X11/i.test(userAgent);
}

const importErrors: Record<string, string> = {
  'file-too-large': 'The 3MF exceeds Prusa’s 100 MB upload limit. Reduce export detail or download it locally.',
  'missing-file': 'Prusa received an empty file. Please export again.',
  'invalid-extension': 'Prusa could not recognize the 3MF file.',
  'invalid-form': 'Prusa could not read the upload. Please try again.',
  'upload-failed': 'Prusa could not store the file. Please try again.',
  'config-missing': 'Prusa’s import service is unavailable. Please try again later.',
};

// Only accept destinations documented by Prusa, including the desktop protocol.
function parseResult(value: unknown): ImportResult {
  const result = value as Partial<ImportResult> | null;
  if (typeof result?.easyprint_url !== 'string' || typeof result?.prusaslicer_url !== 'string') {
    throw new Error('Prusa returned an incomplete import response. Please try again.');
  }
  const web = new URL(result.easyprint_url);
  const desktop = new URL(result.prusaslicer_url);
  if (web.origin !== 'https://www.printables.com' || web.pathname !== '/slice' ||
      desktop.protocol !== 'prusaslicer:' || desktop.hostname !== 'open') {
    throw new Error('Prusa returned an unexpected destination. Please try again.');
  }
  return result as ImportResult;
}

export function uploadPrusa3mf(blob: Blob, fileName: string, options: {
  signal: AbortSignal;
  onProgress: (percent: number) => void;
  sourceUrl?: string;
}): Promise<ImportResult> {
  if (options.signal.aborted) return Promise.reject(new DOMException('Upload cancelled.', 'AbortError'));
  if (blob.size > PRUSA_MAX_FILE_SIZE) return Promise.reject(new Error(importErrors['file-too-large']));
  if (!blob.size) return Promise.reject(new Error('The exported 3MF is empty.'));
  const data = new FormData();
  data.append('file', new File([blob], fileName, { type: 'model/3mf' }));
  data.append('file_name', fileName);
  data.append('file_source_name', 'ColorMix Image Mapper');
  if (options.sourceUrl?.startsWith('https://')) data.append('file_source_url', options.sourceUrl);

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const cleanup = () => options.signal.removeEventListener('abort', abort);
    xhr.open('POST', PRUSA_IMPORT_URL);
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.timeout = 300_000;
    // The endpoint is anonymous: never send credentials or set the multipart boundary manually.
    xhr.withCredentials = false;
    xhr.upload.onprogress = event => {
      if (event.lengthComputable) options.onProgress(Math.min(100, Math.round(event.loaded / event.total * 100)));
    };
    xhr.onload = () => {
      cleanup();
      try {
        const response = JSON.parse(xhr.responseText);
        if (xhr.status < 200 || xhr.status >= 300) {
          throw new Error(importErrors[response?.error] ?? `Prusa upload failed (HTTP ${xhr.status}). Please try again.`);
        }
        resolve(parseResult(response));
      } catch (error) {
        reject(error instanceof SyntaxError ? new Error('Prusa returned an unreadable response. Please try again.') : error);
      }
    };
    xhr.onerror = () => { cleanup(); reject(new Error('Could not reach Prusa. Check your connection and try again.')); };
    xhr.ontimeout = () => { cleanup(); reject(new Error('Prusa upload timed out. Please try again.')); };
    xhr.onabort = () => { cleanup(); reject(new DOMException('Upload cancelled.', 'AbortError')); };
    options.signal.addEventListener('abort', abort, { once: true });
    try { xhr.send(data); } catch (error) { cleanup(); reject(error); }
  });
}

// Browsers only allow window.open shortly after a click, and the export + upload
// takes longer than that. Open the EasyPrint tab synchronously in the click
// handler, show a placeholder, and navigate it once the upload returns a URL.
export function preopenEasyPrintTab(): Window | null {
  const tab = window.open('about:blank', '_blank');
  if (!tab) return null;
  try {
    tab.opener = null;
    const doc = tab.document;
    doc.title = 'Preparing EasyPrint…';
    doc.body.style.cssText = 'margin:0;display:grid;place-items:center;min-height:100vh;background:#131e2c;color:#e7ecef;font:16px system-ui,sans-serif';
    doc.body.textContent = 'Preparing your model for EasyPrint… This tab will continue automatically.';
  } catch { /* placeholder is cosmetic */ }
  return tab;
}

export function closePreopenedTab(tab: Window | null): void {
  try { if (tab && !tab.closed) tab.close(); } catch { /* already gone */ }
}

// Navigates the pre-opened tab when there is one; otherwise falls back to a
// regular open, which may be blocked. The handoff dialog always keeps a link.
export function openPrusaDestination(target: PrusaTarget, url: string, tab: Window | null = null): void {
  if (target === 'easyprint') {
    if (tab && !tab.closed) { tab.location.replace(url); return; }
    window.open(url, '_blank', 'noopener,noreferrer');
  } else {
    const link = document.createElement('a');
    link.href = url;
    link.click();
  }
}
