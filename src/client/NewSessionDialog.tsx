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
  RunSessionCommandInput,
  SessionCommandInfo,
} from '../shared/types';
import { CommandHint, CommandPalette } from './CommandPalette';
import { parseCommandDraft, unavailableCommandReason } from './command-draft';
import { ConfirmDialog } from './ConfirmDialog';
import { ModelPicker } from './ModelPicker';
import { useCommandPalette } from './useCommandPalette';

export function NewSessionDialog({
  projects,
  models = [],
  defaultModel,
  busy,
  onCancel,
  onCreate,
  onCreateRepository,
  loadCommands,
}: {
  projects: ProjectInfo[];
  models?: ModelInfo[];
  defaultModel?: string;
  busy: boolean;
  onCancel: () => void;
  onCreate: (input: {
    cwd: string;
    name?: string;
    model?: string;
    initialPrompt?: string;
    initialCommand?: RunSessionCommandInput;
  }) => void;
  onCreateRepository?: (input: CreateRepositoryInput) => Promise<ProjectInfo>;
  loadCommands?: (cwd: string) => Promise<{ commands: SessionCommandInfo[] }>;
}) {
  const [cwd, setCwd] = useState('');
  const [name, setName] = useState('');
  const [model, setModel] = useState('');
  const [initialPrompt, setInitialPrompt] = useState('');
  const [commands, setCommands] = useState<SessionCommandInfo[]>([]);
  const [commandsLoading, setCommandsLoading] = useState(false);
  const [commandsError, setCommandsError] = useState<string>();
  const [commandError, setCommandError] = useState<string>();
  const [pendingCommand, setPendingCommand] = useState<{
    command: SessionCommandInfo;
    argument: string;
  }>();
  const [repoOpen, setRepoOpen] = useState(false);
  const [repoName, setRepoName] = useState('');
  const [repoVisibility, setRepoVisibility] = useState<RepositoryVisibility>('private');
  const [creatingRepo, setCreatingRepo] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const initialPromptRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || busy || pendingCommand) return;
      onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel, pendingCommand]);

  useEffect(() => {
    setCommandError(undefined);
    setPendingCommand(undefined);
    if (!cwd || !loadCommands) {
      setCommands([]);
      setCommandsLoading(false);
      setCommandsError(undefined);
      return;
    }
    let cancelled = false;
    setCommands([]);
    setCommandsLoading(true);
    setCommandsError(undefined);
    void loadCommands(cwd).then(
      (result) => {
        if (cancelled) return;
        setCommands(result.commands);
        setCommandsLoading(false);
      },
      (cause: unknown) => {
        if (cancelled) return;
        setCommands([]);
        setCommandsLoading(false);
        setCommandsError(
          cause instanceof Error && cause.message
            ? `Commands could not be loaded: ${cause.message}`
            : 'Commands could not be loaded for this project.',
        );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [cwd, loadCommands]);

  const palette = useCommandPalette({
    draft: initialPrompt,
    commands,
    enabled: Boolean(cwd) && !busy,
    onDraftChange: setInitialPrompt,
    onCommandError: setCommandError,
    textareaRef: initialPromptRef,
  });

  const changeInitialPrompt = (value: string) => {
    palette.resetPalette();
    setCommandError(undefined);
    setInitialPrompt(value);
  };

  const createWith = (extra: {
    initialPrompt?: string;
    initialCommand?: RunSessionCommandInput;
  }) => {
    setCommandError(undefined);
    onCreate({
      cwd,
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(model.trim() ? { model: model.trim() } : {}),
      ...extra,
    });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const prompt = initialPrompt.trim();
    if (!prompt) {
      createWith({});
      return;
    }
    if (prompt.startsWith('!')) {
      setCommandError(
        "Shell commands (! and !!) are only available in Pi's terminal, not from the prompt box.",
      );
      return;
    }
    if (prompt.startsWith('/')) {
      if (commandsLoading) {
        setCommandError('Commands are still loading. Try again in a moment.');
        return;
      }
      if (commandsError) {
        setCommandError(commandsError);
        return;
      }
      const parsed = parseCommandDraft(prompt);
      const command = parsed
        ? commands.find((candidate) => candidate.name === parsed.name)
        : undefined;
      if (!command) {
        setCommandError(
          parsed && parsed.name
            ? `/${parsed.name} is not available in Hurrdurr's command palette. Choose a suggested command or use Pi's terminal.`
            : "Choose a command from the palette or use Pi's terminal.",
        );
        return;
      }
      if (command.policy === 'unavailable') {
        setCommandError(unavailableCommandReason(command));
        return;
      }
      const argument = parsed?.argument.trim() ?? '';
      setCommandError(undefined);
      if (command.policy === 'confirm') {
        setPendingCommand({ command, argument });
        return;
      }
      createWith({ initialCommand: { name: command.name, argument } });
      return;
    }
    createWith({ initialPrompt: prompt });
  };

  const confirmPendingCommand = () => {
    if (!pendingCommand || busy) return;
    const { command, argument } = pendingCommand;
    createWith({ initialCommand: { name: command.name, argument, confirm: true } });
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
    <>
      <div
        className="dialog-backdrop"
        role="presentation"
        onMouseDown={busy ? undefined : onCancel}
      >
        <section
          className="dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-session-title"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <div className="dialog-handle" />
          <h2 id="new-session-title">New Pi session</h2>
          <p className="dialog-description">
            Starts a new persistent Herdr Core terminal. Type / in the initial prompt to run a Pi
            command.
          </p>
          {repoOpen && onCreateRepository && (
            <div className="new-repository-panel">
              <div>
                <h3>New repository</h3>
                <p className="form-note">
                  Creates a GitHub repository, commits a starter README on main, and configures
                  origin sync for the new project.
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
                  onChange={(event) =>
                    setRepoVisibility(event.target.value as RepositoryVisibility)
                  }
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
            <div className="initial-prompt-field">
              <label htmlFor="new-session-initial-prompt">
                <span className="field-label">
                  Initial prompt{' '}
                  <span className="optional" aria-hidden="true">
                    optional
                  </span>
                </span>
              </label>
              <div className="new-session-prompt">
                <textarea
                  id="new-session-initial-prompt"
                  ref={initialPromptRef}
                  value={initialPrompt}
                  onChange={(event) => changeInitialPrompt(event.target.value)}
                  onKeyDown={(event) => {
                    palette.handleKeyDown(event);
                  }}
                  rows={4}
                  placeholder="Start work immediately, or type / for commands"
                  aria-describedby="new-session-prompt-help"
                />
                <span id="new-session-prompt-help" className="visually-hidden">
                  Type slash to open the Pi command palette for the selected project. Plain text
                  starts Pi with that prompt.
                </span>
                {palette.paletteOpen && (
                  <CommandPalette
                    commands={commands}
                    visibleCommands={palette.visibleCommands}
                    query={palette.query}
                    activeIndex={palette.activeIndex}
                    onActiveChange={palette.setPaletteIndex}
                    onSelect={palette.selectCommand}
                    loading={commandsLoading}
                    error={commandsError}
                    emptyMessage="No Pi commands are available for this project."
                  />
                )}
                {palette.commandDraft && (
                  <CommandHint draft={palette.commandDraft} command={palette.commandLine} />
                )}
                {commandError && (
                  <p className="command-error" role="alert">
                    {commandError}
                  </p>
                )}
              </div>
            </div>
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
      {pendingCommand && (
        <ConfirmDialog
          title={`Run /${pendingCommand.command.name}?`}
          description={pendingCommand.command.confirmation ?? pendingCommand.command.description}
          confirmLabel={`Run /${pendingCommand.command.name}`}
          busyConfirmLabel="Starting…"
          busy={busy}
          onCancel={() => setPendingCommand(undefined)}
          onConfirm={confirmPendingCommand}
        />
      )}
    </>
  );
}
