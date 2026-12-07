import { useEffect, useRef } from 'react';
import type { PrusaTarget } from '../lib/export/prusaImport';

type Props = {
  upload: { target: PrusaTarget; progress: number | null } | null;
  handoff: { target: PrusaTarget; url: string } | null;
  onCancel: () => void;
  onDismiss: () => void;
};

const label = (target: PrusaTarget) => target === 'easyprint' ? 'EasyPrint' : 'PrusaSlicer';

// Modal handoff, kept in step with 3d-ghost-generator: progress while uploading,
// then a real link the user can click if the browser blocked the automatic open.
export function PrusaHandoffDialog({ upload, handoff, onCancel, onDismiss }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const open = Boolean(upload || handoff);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  const target = upload?.target ?? handoff?.target ?? 'easyprint';
  const status = upload
    ? upload.progress === null ? `Preparing 3MF for ${label(target)}…`
      : upload.progress >= 100 ? 'Preparing your model…'
      : `Uploading 3MF to Prusa… ${upload.progress}%`
    : handoff ? 'Model ready. Use the button below if it did not open. Links expire in 30 minutes.' : '';

  return (
    <dialog
      ref={dialog}
      className="prusa-dialog"
      aria-labelledby="prusa-dialog-heading"
      onCancel={event => { if (upload) { event.preventDefault(); onCancel(); } }}
      onClose={() => { if (!upload) onDismiss(); }}
    >
      <h2 id="prusa-dialog-heading">{target === 'easyprint' ? 'Print with EasyPrint' : 'Open in PrusaSlicer'}</h2>
      <p role="status" aria-live="polite">{status}</p>
      {upload && <progress aria-label="Prusa upload progress" max="100" value={upload.progress ?? undefined} />}
      {handoff && <a
        className="primary-button prusa-continue"
        href={handoff.url}
        target={handoff.target === 'easyprint' ? '_blank' : undefined}
        rel="noopener noreferrer"
      >
        {handoff.target === 'easyprint' ? 'Continue to EasyPrint ↗' : 'Open PrusaSlicer'}
      </a>}
      <button type="button" onClick={upload ? onCancel : () => dialog.current?.close()}>
        {upload ? 'Cancel upload' : 'Done'}
      </button>
    </dialog>
  );
}
