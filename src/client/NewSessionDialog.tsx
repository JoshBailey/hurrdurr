import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';

import type { ModelInfo, ProjectInfo } from '../shared/types';

export function NewSessionDialog({
  projects,
  models = [],
  busy,
  onCancel,
  onCreate,
}: {
  projects: ProjectInfo[];
  models?: ModelInfo[];
  busy: boolean;
  onCancel: () => void;
  onCreate: (input: { cwd: string; name?: string; model?: string; initialPrompt?: string }) => void;
}) {
  const [cwd, setCwd] = useState('');
  const [name, setName] = useState('');
  const [model, setModel] = useState('');
  const [initialPrompt, setInitialPrompt] = useState('');
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    onCreate({
      cwd,
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(model.trim() ? { model: model.trim() } : {}),
      ...(initialPrompt.trim() ? { initialPrompt: initialPrompt.trim() } : {}),
    });
  };

  /**
   * Enter advances through the form instead of submitting early. The textarea keeps
   * its newline behavior, and Enter in the last visible field falls through to the
   * browser's implicit submit.
   */
  const advanceOnEnter = (event: ReactKeyboardEvent<HTMLFormElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    const target = event.target;
    if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement)) return;

    const fields = Array.from(
      formRef.current?.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
        'input, select, textarea',
      ) ?? [],
    );
    const visibleFields = fields.filter((field) => {
      if (field instanceof HTMLInputElement && field.disabled) return false;
      const details = field.closest('details');
      return !details || details.open;
    });
    const next = visibleFields[visibleFields.indexOf(target) + 1];
    if (!next) return;

    event.preventDefault();
    next.focus();
  };

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={busy ? undefined : onCancel}>
      <section
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-session-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="dialog-handle" />
        <h2 id="new-session-title">New Pi session</h2>
        <p className="dialog-description">Starts a new persistent Herdr Core terminal.</p>
        <form ref={formRef} onSubmit={submit} onKeyDown={advanceOnEnter}>
          <label>
            Project
            <select
              className={cwd ? undefined : 'field-highlight'}
              value={cwd}
              onChange={(event) => setCwd(event.target.value)}
              required
              autoFocus
            >
              <option value="" disabled>
                Select a project
              </option>
              {projects.map((project) => (
                <option value={project.path} key={project.path}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span className="field-label">
              Display name{' '}
              <span className="optional" aria-hidden="true">
                optional
              </span>
            </span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={100}
              placeholder="Pi defaults if omitted"
            />
          </label>
          <label>
            <span className="field-label">
              Initial prompt{' '}
              <span className="optional" aria-hidden="true">
                optional
              </span>
            </span>
            <textarea
              value={initialPrompt}
              onChange={(event) => setInitialPrompt(event.target.value)}
              rows={4}
              placeholder="Start work immediately"
            />
          </label>
          <details className="advanced-options">
            <summary>Advanced options</summary>
            <div className="advanced-options-body">
              <label>
                <span className="field-label">
                  Model{' '}
                  <span className="optional" aria-hidden="true">
                    optional
                  </span>
                </span>
                <input
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  list="pi-model-suggestions"
                  maxLength={200}
                  placeholder="Pi default"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>
            </div>
            {models.length > 0 && (
              <datalist id="pi-model-suggestions">
                {models.map((option) => (
                  <option
                    value={`${option.provider}/${option.id}`}
                    key={`${option.provider}/${option.id}`}
                  />
                ))}
              </datalist>
            )}
          </details>
          <div className="dialog-actions">
            <button className="secondary-button" type="button" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
            <button className="primary-button" type="submit" disabled={busy || !cwd}>
              {busy ? 'Starting…' : 'Start session'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
