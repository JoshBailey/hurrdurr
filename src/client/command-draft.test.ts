import { describe, expect, it } from 'vitest';

import type { SessionCommandInfo } from '../shared/types';
import {
  completionDraft,
  filterCommands,
  parseCommandDraft,
  sourceLabel,
  unavailableCommandReason,
} from './command-draft';

const commands: SessionCommandInfo[] = [
  {
    name: 'name',
    description: 'Set the session display name',
    argumentHint: '<name>',
    source: 'builtin',
    policy: 'run',
  },
  {
    name: 'model',
    description: 'Select a model by its exact provider/id',
    argumentHint: '<provider/model>',
    source: 'builtin',
    policy: 'run',
  },
  {
    name: 'compact',
    description: 'Compact the session context into a summary',
    argumentHint: '[instructions]',
    source: 'builtin',
    policy: 'confirm',
  },
  {
    name: 'quit',
    description: 'Quit Pi',
    source: 'builtin',
    policy: 'unavailable',
    reason: 'Use End Session in Hurrdurr so the pane is closed cleanly.',
  },
  {
    name: 'review',
    description: 'Review staged changes',
    argumentHint: '[focus]',
    source: 'prompt',
    policy: 'run',
  },
  {
    name: 'deploy',
    description: 'Deploy notes without an argument hint',
    source: 'skill',
    policy: 'run',
  },
];

describe('parseCommandDraft', () => {
  it('returns undefined for plain text drafts', () => {
    expect(parseCommandDraft('hello')).toBeUndefined();
    expect(parseCommandDraft('')).toBeUndefined();
  });

  it('treats a bare slash as an empty query', () => {
    expect(parseCommandDraft('/')).toEqual({
      query: '',
      name: '',
      argument: '',
      hasArguments: false,
    });
  });

  it('parses a command name without arguments', () => {
    expect(parseCommandDraft('/mo')).toEqual({
      query: 'mo',
      name: 'mo',
      argument: '',
      hasArguments: false,
    });
  });

  it('splits the command name from everything after the first whitespace', () => {
    expect(parseCommandDraft('/compact  focus later')).toEqual({
      query: 'compact',
      name: 'compact',
      argument: ' focus later',
      hasArguments: true,
    });
  });
});

describe('filterCommands', () => {
  it('keeps catalog order for an empty query', () => {
    expect(filterCommands(commands, '').map((command) => command.name)).toEqual([
      'name',
      'model',
      'compact',
      'quit',
      'review',
      'deploy',
    ]);
  });

  it('filters case-insensitively and ranks prefix matches first', () => {
    expect(filterCommands(commands, 'M').map((command) => command.name)).toEqual([
      'model',
      'name',
      'compact',
    ]);
  });

  it('returns nothing when no command matches', () => {
    expect(filterCommands(commands, 'mystery')).toEqual([]);
  });
});

describe('completionDraft', () => {
  it('trails a space when the command has an argument hint', () => {
    expect(completionDraft(commands[1]!)).toBe('/model ');
    expect(completionDraft(commands[4]!)).toBe('/review ');
  });

  it('trails a space for templates and skills without an argument hint', () => {
    expect(completionDraft(commands[5]!)).toBe('/deploy ');
  });

  it('does not trail a space for built-ins without an argument hint', () => {
    expect(completionDraft(commands[3]!)).toBe('/quit');
  });
});

describe('command presentation helpers', () => {
  it('labels built-in, template, and skill sources', () => {
    expect(sourceLabel(commands[0]!)).toBe('Built-in');
    expect(sourceLabel(commands[4]!)).toBe('Template');
    expect(sourceLabel(commands[5]!)).toBe('Skill');
  });

  it('uses the catalog reason or a terminal-only fallback for unavailable commands', () => {
    expect(unavailableCommandReason(commands[3]!)).toBe(
      'Use End Session in Hurrdurr so the pane is closed cleanly.',
    );
    expect(unavailableCommandReason({ ...commands[3]!, reason: undefined })).toBe(
      "/quit is only available in Pi's terminal.",
    );
  });
});
