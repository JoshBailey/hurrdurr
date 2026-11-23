import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';

export function RenameSessionDialog({
  currentName,
  busy,
  onCancel,
  onRename,
}: {
  currentName: string;
  busy: boolean;
  onCancel: () => void;
  onRename: (name: string) => void;
}) {
  const [name, setName] = useState(currentName);
  const dialogRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    return () => returnFocusRef.current?.focus();
  }, []);

  const trapFocus = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Tab') return;
    const controls = dialogRef.current?.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
      'input:not(:disabled), button:not(:disabled)',
    );
    if (!controls?.length) {
      event.preventDefault();
      return;
    }
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed) onRename(trimmed);
  };

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={busy ? undefined : onCancel}>
      <section
        ref={dialogRef}
        className="dialog rename-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rename-session-title"
        onKeyDown={trapFocus}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="dialog-handle" />
        <h2 id="rename-session-title">Rename session</h2>
        <p className="dialog-description">
          The name is saved with the Pi session, so it survives a resume.
        </p>
        <form onSubmit={submit}>
          <label>
            Session name
            <input
              ref={inputRef}
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={100}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              required
            />
          </label>
          <div className="dialog-actions">
            <button className="secondary-button" type="button" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
            <button className="primary-button" type="submit" disabled={busy || !name.trim()}>
              {busy ? 'Saving…' : 'Save name'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
