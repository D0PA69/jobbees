import { useEffect, useRef } from 'react';

interface EditorialDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  wide?: boolean;
  children: React.ReactNode;
}

export function EditorialDialog({
  open,
  onClose,
  title,
  wide = false,
  children,
}: EditorialDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useRef(`dlg-title-${Math.random().toString(36).slice(2, 8)}`).current;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Fallback light-dismiss for browsers lacking native closedby="any"
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) {
        dialog.close();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [onClose]);

  return (
    <dialog
      ref={dialogRef}
      className={`editorial-dialog ${wide ? 'dialog-wide' : ''}`}
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div style={{ padding: 'clamp(1.5rem, 3vw, 2.25rem)' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            gap: '1rem',
            paddingBlockEnd: '1.25rem',
            marginBlockEnd: '1.5rem',
            borderBlockEnd: '1px solid var(--hairline-light)',
          }}
        >
          <div>
            <h1 id={titleId} className="display-sub">
              {title}
            </h1>
          </div>
          <button
            type="button"
            className="btn-editorial-outline btn-compact"
            onClick={() => dialogRef.current?.close()}
            aria-label={`Close ${title}`}
          >
            Close
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
