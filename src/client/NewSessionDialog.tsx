import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';

import type {
  CreateRepositoryInput,
  ModelInfo,
  ProjectInfo,
  RepositoryVisibility,
} from '../shared/types';
import { ModelPicker } from './ModelPicker';

export function NewSessionDialog({
  projects,
  models = [],
  defaultModel,
  busy,
  onCancel,
  onCreate,
  onCreateRepository,
}: {
  projects: ProjectInfo[];
  models?: ModelInfo[];
  defaultModel?: string;
  busy: boolean;
  onCancel: () => void;
  onCreate: (input: { cwd: string; name?: string; model?: string; initialPrompt?: string }) => void;
  onCreateRepository?: (input: CreateRepositoryInput) => Promise<ProjectInfo>;
}) {
  const [cwd, setCwd] = useState('');
  const [name, setName] = useState('');
  const [model, setModel] = useState('');
  const [initialPrompt, setInitialPrompt] = useState('');
  const [repoOpen, setRepoOpen] = useState(false);
  const [repoName, setRepoName] = useState('');
  const [repoVisibility, setRepoVisibility] = useState<RepositoryVisibility>('private');
  const [creatingRepo, setCreatingRepo] = useState(false);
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

  const createRepository = async () => {
    const trimmed = repoName.trim();
    if (!trimmed || !onCreateRepository) return;
    setCreatingRepo(true);
    try {
      const project = await onCreateRepository({ name: trimmed, visibility: repoVisibility });
      setCwd(project.path);
      setRepoOpen(false);
      setRepoName('');
      setRepoVisibility('private');
    } catch {
      // The parent reports failures in the app-level toast; keep the form open so
      // the name can be corrected and retried.
    } finally {
      setCreatingRepo(false);
    }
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
        {repoOpen && onCreateRepository && (
          <div className="new-repository-panel">
            <div>
              <h3>New repository</h3>
              <p className="form-note">
                Creates a GitHub repository, commits a starter README on main, and configures origin
                sync for the new project.
              </p>
            </div>
            <label>
              Repository name
              <input
                value={repoName}
                onChange={(event) => setRepoName(event.target.value)}
                maxLength={100}
                placeholder="my-project"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
              />
            </label>
            <label>
              Visibility
              <select
                value={repoVisibility}
                onChange={(event) => setRepoVisibility(event.target.value as RepositoryVisibility)}
              >
                <option value="private">Private</option>
                <option value="public">Public</option>
              </select>
            </label>
            <div className="new-repository-actions">
              <button
                className="secondary-button"
                type="button"
                onClick={() => {
                  setRepoOpen(false);
                  setRepoName('');
                }}
                disabled={busy || creatingRepo}
              >
                Cancel
              </button>
              <button
                className="primary-button"
                type="button"
                onClick={() => void createRepository()}
                disabled={busy || creatingRepo || !repoName.trim()}
              >
                {creatingRepo ? 'Creating…' : 'Create repository'}
              </button>
            </div>
          </div>
        )}
        <form ref={formRef} onSubmit={submit} onKeyDown={advanceOnEnter}>
          <div className="project-field">
            <label htmlFor="new-session-project">Project</label>
            <div className="project-picker-row">
              <select
                id="new-session-project"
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
              {onCreateRepository && (
                <button
                  className="secondary-button new-repository-toggle"
                  type="button"
                  onClick={() => setRepoOpen((open) => !open)}
                  disabled={busy || creatingRepo}
                  aria-expanded={repoOpen}
                >
                  New repository
                </button>
              )}
            </div>
          </div>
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
              <ModelPicker
                models={models}
                model={model}
                onModelChange={setModel}
                optional
                placeholder={defaultModel ? `Pi default: ${defaultModel}` : 'Pi default'}
              />
            </div>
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
