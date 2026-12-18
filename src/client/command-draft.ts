import type { SessionCommandInfo } from '../shared/types';

export interface CommandDraft {
  /** Text after `/` before the first whitespace, used to filter the palette. */
  query: string;
  /** Command name as typed (without `/`). */
  name: string;
  /** Everything after the command name. */
  argument: string;
  hasArguments: boolean;
}

/** Parse a draft that begins with `/`; plain text drafts return undefined. */
export function parseCommandDraft(draft: string): CommandDraft | undefined {
  if (!draft.startsWith('/')) return undefined;
  const rest = draft.slice(1);
  const separator = rest.search(/\s/);
  if (separator === -1) {
    return { query: rest, name: rest, argument: '', hasArguments: false };
  }
  const name = rest.slice(0, separator);
  const argument = rest.slice(separator + 1);
  return { query: name, name, argument, hasArguments: true };
}

export function sourceLabel(command: SessionCommandInfo): string {
  if (command.source === 'prompt') return 'Template';
  if (command.source === 'skill') return 'Skill';
  return 'Built-in';
}

/**
 * Filter the catalog by a raw (mixed-case) query and rank prefix matches first.
 * An empty query keeps the catalog order.
 */
export function filterCommands(
  commands: SessionCommandInfo[],
  query: string,
): SessionCommandInfo[] {
  const normalized = query.toLowerCase();
  return commands
    .filter((command) => command.name.toLowerCase().includes(normalized))
    .sort((a, b) => {
      if (!normalized) return 0;
      const aStarts = a.name.toLowerCase().startsWith(normalized) ? 0 : 1;
      const bStarts = b.name.toLowerCase().startsWith(normalized) ? 0 : 1;
      return aStarts - bStarts;
    });
}

/** Draft text left in the textarea after completing a command from the palette. */
export function completionDraft(command: SessionCommandInfo): string {
  // A prompt template or skill accepts optional free text; leave the cursor ready for it.
  if (command.source !== 'builtin' && command.argumentHint === undefined) {
    return `/${command.name} `;
  }
  if (command.argumentHint !== undefined) return `/${command.name} `;
  return `/${command.name}`;
}

export function unavailableCommandReason(command: SessionCommandInfo): string {
  return command.reason ?? `/${command.name} is only available in Pi's terminal.`;
}
