import { useEffect, useState, type FormEvent } from 'react';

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
        <form onSubmit={submit}>
          <label>
            Project
            <select value={cwd} onChange={(event) => setCwd(event.target.value)} required>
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
            Display name <span className="optional">optional</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={100}
              placeholder="Pi defaults if omitted"
              autoFocus
            />
          </label>
          <label>
            Model <span className="optional">optional</span>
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
          <label>
            Initial prompt <span className="optional">optional</span>
            <textarea
              value={initialPrompt}
              onChange={(event) => setInitialPrompt(event.target.value)}
              rows={4}
              placeholder="Start work immediately"
            />
          </label>
          <p className="form-note">
            Type a model name or pick a suggestion from the Pi catalog on this machine. Thinking,
            tools, and permissions use your Pi defaults.
          </p>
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
