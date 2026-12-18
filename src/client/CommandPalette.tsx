import type { SessionCommandInfo } from '../shared/types';
import { sourceLabel, type CommandDraft } from './command-draft';

function CommandMeta({ command }: { command: SessionCommandInfo }) {
  return (
    <>
      {command.argumentHint && (
        <span className="command-argument-hint">{command.argumentHint}</span>
      )}
      {command.policy === 'confirm' && (
        <span className="command-badge command-badge-confirm">Confirm</span>
      )}
      {command.policy === 'unavailable' && (
        <span className="command-badge command-badge-unavailable">Terminal only</span>
      )}
      <span className={`command-source command-source-${command.source}`}>
        {sourceLabel(command)}
      </span>
    </>
  );
}

/**
 * Slash-command suggestion list shared by the session composer and the new-session
 * dialog. Callers own palette state through `useCommandPalette`.
 */
export function CommandPalette({
  commands,
  visibleCommands,
  query,
  activeIndex,
  onActiveChange,
  onSelect,
  loading = false,
  error,
  emptyMessage,
}: {
  commands: SessionCommandInfo[];
  visibleCommands: SessionCommandInfo[];
  query: string;
  activeIndex: number;
  onActiveChange: (index: number) => void;
  onSelect: (command: SessionCommandInfo) => void;
  loading?: boolean;
  error?: string;
  emptyMessage?: string;
}) {
  const activeCommand = visibleCommands[activeIndex];
  return (
    <div className="command-palette" role="listbox" aria-label="Pi commands">
      <div className="command-palette-header">
        <strong>Pi commands</strong>
        <span>↑↓ browse · Enter/Tab complete · Esc close</span>
      </div>
      {loading ? (
        <p className="command-palette-empty">Loading commands…</p>
      ) : visibleCommands.length === 0 ? (
        <p
          className={`command-palette-empty${error ? ' command-palette-error' : ''}`}
          role={error ? 'alert' : undefined}
        >
          {error ??
            (commands.length === 0
              ? (emptyMessage ?? 'Loading commands…')
              : `No commands match “/${query}”.`)}
        </p>
      ) : (
        <div className="command-options">
          {visibleCommands.map((command, index) => (
            <button
              key={command.name}
              className="command-option"
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              data-active={index === activeIndex}
              data-unavailable={command.policy === 'unavailable'}
              title={`/${command.name}${command.argumentHint ? ` ${command.argumentHint}` : ''} — ${command.description}`}
              onMouseEnter={() => onActiveChange(index)}
              onClick={() => onSelect(command)}
            >
              <span className="command-option-head">
                <code>/{command.name}</code>
                <CommandMeta command={command} />
              </span>
              <span className="command-option-description">{command.description}</span>
            </button>
          ))}
        </div>
      )}
      {activeCommand && (activeCommand.reason || activeCommand.confirmation) && (
        <p className="command-detail">
          {activeCommand.policy === 'unavailable'
            ? activeCommand.reason
            : activeCommand.confirmation}
        </p>
      )}
    </div>
  );
}

/**
 * Inline explanation for a typed command with arguments: the matched catalog entry
 * plus its policy details, or a warning when the name is unknown.
 */
export function CommandHint({
  draft,
  command,
}: {
  draft: CommandDraft;
  command?: SessionCommandInfo;
}) {
  if (!draft.hasArguments || !draft.name) return null;
  return (
    <div className={`command-hint${command ? '' : ' command-hint-warning'}`} role="status">
      {command ? (
        <>
          <span className="command-hint-head">
            <code>/{command.name}</code>
            <CommandMeta command={command} />
          </span>
          <span>{command.reason ?? command.confirmation ?? command.description}</span>
        </>
      ) : (
        <span>Unknown command — choose a command from the palette or use Pi&apos;s terminal.</span>
      )}
    </div>
  );
}
