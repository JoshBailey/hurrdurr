import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';

import { CONFIG_DIR_NAME, loadSkills, parseFrontmatter } from '@earendil-works/pi-coding-agent';

import type { SessionCommandInfo } from '../shared/types';

interface BuiltinCommandDefinition {
  name: string;
  description: string;
  argumentHint?: string;
  policy: SessionCommandInfo['policy'];
  reason?: string;
  confirmation?: string;
}

/**
 * Pi's interactive commands, mirroring the installed Pi 1.10 command menu. Only commands
 * that work headlessly with validated arguments are offered as runnable here. Anything
 * that opens Pi's own selector, changes lifecycle/auth/trust, or uploads a transcript is
 * listed as unavailable so the palette explains where it belongs instead of typing it
 * into the editor and blocking the session.
 */
const BUILTIN_COMMANDS: ReadonlyArray<BuiltinCommandDefinition> = [
  {
    name: 'name',
    description: 'Set the session display name',
    argumentHint: '<name>',
    policy: 'run',
  },
  {
    name: 'model',
    description: 'Select a model by its exact provider/id',
    argumentHint: '<provider/model>',
    policy: 'run',
  },
  {
    name: 'thinking',
    description: 'Set the reasoning effort level',
    argumentHint: '<level>',
    policy: 'run',
  },
  {
    name: 'compact',
    description: 'Compact the session context into a summary',
    argumentHint: '[instructions]',
    policy: 'confirm',
    confirmation:
      'Pi replaces the active model context with a summary. Earlier transcript entries remain on disk, but leave the model context.',
  },
  {
    name: 'reload',
    description: 'Reload Pi extensions, skills, templates, themes, and context files',
    policy: 'confirm',
    confirmation:
      'Reloads Pi resources for this live session. Extensions, skills, and prompt templates can change while the session stays open.',
  },
  {
    name: 'settings',
    description: 'Open Pi settings',
    policy: 'unavailable',
    reason:
      "Settings open Pi's terminal menu. Use Hurrdurr's rename and model controls, or Pi's terminal for settings.",
  },
  {
    name: 'scoped-models',
    description: 'Configure models used for interactive cycling',
    policy: 'unavailable',
    reason: "This opens Pi's interactive model selector.",
  },
  {
    name: 'tree',
    description: 'Navigate the session tree and switch branches',
    policy: 'unavailable',
    reason: "Use Pi's terminal to navigate the session tree.",
  },
  {
    name: 'export',
    description: 'Export the session as HTML or JSONL',
    policy: 'unavailable',
    reason: 'Exports write to the Pi host. Use Pi instead.',
  },
  {
    name: 'import',
    description: 'Import a JSONL session from a path',
    policy: 'unavailable',
    reason: 'Importing creates a session outside Hurrdurr. Use Pi instead.',
  },
  {
    name: 'share',
    description: 'Share the session as an artifact or gist',
    policy: 'unavailable',
    reason:
      'Sharing uploads the transcript outside this tailnet. Use Pi directly if you intend to share it.',
  },
  {
    name: 'bug',
    description: 'Prepare a bug report for the Pi developers',
    policy: 'unavailable',
    reason: "Bug reports open an interactive flow in Pi's terminal.",
  },
  {
    name: 'copy',
    description: 'Copy the last assistant message to the Pi host clipboard',
    policy: 'unavailable',
    reason: "Clipboard access belongs to the Pi host. Use Pi's terminal.",
  },
  {
    name: 'session',
    description: 'Show session information and statistics',
    policy: 'unavailable',
    reason:
      "Hurrdurr shows session stats above the transcript; the full report renders in Pi's terminal.",
  },
  {
    name: 'changelog',
    description: 'Show Pi changelog entries',
    policy: 'unavailable',
    reason: "Changelog entries render in Pi's terminal.",
  },
  {
    name: 'hotkeys',
    description: 'Show Pi keyboard shortcuts',
    policy: 'unavailable',
    reason: "Keybinding help renders in Pi's terminal.",
  },
  {
    name: 'fork',
    description: 'Create a new session from an earlier user message',
    policy: 'unavailable',
    reason: "Use Pi's terminal for branching and forks.",
  },
  {
    name: 'clone',
    description: 'Duplicate the current session at its current position',
    policy: 'unavailable',
    reason: "Use Pi's terminal to clone a session.",
  },
  {
    name: 'trust',
    description: 'Save a project trust decision for future Pi processes',
    policy: 'unavailable',
    reason: "Project trust is a Pi security decision and needs Pi's terminal.",
  },
  {
    name: 'login',
    description: 'Configure provider authentication',
    policy: 'unavailable',
    reason: "Authentication changes require Pi's terminal.",
  },
  {
    name: 'logout',
    description: 'Remove provider authentication',
    policy: 'unavailable',
    reason: "Authentication changes require Pi's terminal.",
  },
  {
    name: 'mcp',
    description: 'Manage MCP servers, sign-in, and exposure',
    policy: 'unavailable',
    reason: "MCP setup is interactive and lives in Pi's terminal.",
  },
  {
    name: 'new',
    description: 'Start a new Pi session',
    policy: 'unavailable',
    reason: "Use Hurrdurr's New session button instead so the pane is tracked and cleaned up.",
  },
  {
    name: 'resume',
    description: 'Resume another Pi session',
    policy: 'unavailable',
    reason: "Use Hurrdurr's History list to resume a session.",
  },
  {
    name: 'quit',
    description: 'Quit Pi',
    policy: 'unavailable',
    reason: 'Use End Session in Hurrdurr so the pane is closed cleanly.',
  },
];

const BUILTIN_NAMES = new Set(BUILTIN_COMMANDS.map((command) => command.name));

function builtinCommands(): SessionCommandInfo[] {
  return BUILTIN_COMMANDS.map((command) => ({
    name: command.name,
    description: command.description,
    ...(command.argumentHint ? { argumentHint: command.argumentHint } : {}),
    source: 'builtin',
    policy: command.policy,
    ...(command.reason ? { reason: command.reason } : {}),
    ...(command.confirmation ? { confirmation: command.confirmation } : {}),
  }));
}

function templateDescription(body: string): string {
  const firstLine = body.split('\n').find((line) => line.trim());
  if (!firstLine) return '';
  const trimmed = firstLine.trim();
  return trimmed.length > 60 ? `${trimmed.slice(0, 60)}...` : trimmed;
}

async function isLoadableFile(path: string, isFile: boolean, isSymlink: boolean): Promise<boolean> {
  if (isFile) return true;
  if (!isSymlink) return false;
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * Loads prompt templates from the same conventional directories Pi scans for direct
 * `.md` children. Settings/package-provided explicit prompt paths are not modelled here;
 * missing commands default to unavailable in the palette, never to raw pass-through.
 */
async function discoverPromptTemplates(
  cwd: string,
  agentDir: string,
): Promise<SessionCommandInfo[]> {
  const directories = [
    { path: join(agentDir, 'prompts'), scope: 'user' },
    { path: resolve(cwd, CONFIG_DIR_NAME, 'prompts'), scope: 'project' },
  ];
  const templates = new Map<string, SessionCommandInfo>();
  for (const directory of directories) {
    let entries;
    try {
      entries = await readdir(directory.path, { withFileTypes: true });
    } catch {
      continue;
    }
    // Pi's project/user discovery order keeps the user template when names collide.
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.name.endsWith('.md')) continue;
      const path = join(directory.path, entry.name);
      if (!(await isLoadableFile(path, entry.isFile(), entry.isSymbolicLink()))) continue;
      const name = basename(entry.name, '.md');
      if (!name || BUILTIN_NAMES.has(name) || templates.has(name)) continue;
      try {
        const raw = await readFile(path, 'utf8');
        const { frontmatter, body } = parseFrontmatter<Record<string, unknown>>(raw);
        const description =
          typeof frontmatter.description === 'string' && frontmatter.description.trim()
            ? frontmatter.description.trim()
            : templateDescription(body);
        const argumentHint =
          typeof frontmatter['argument-hint'] === 'string' && frontmatter['argument-hint'].trim()
            ? frontmatter['argument-hint'].trim()
            : undefined;
        templates.set(name, {
          name,
          description: description || `Prompt template (${directory.scope})`,
          ...(argumentHint ? { argumentHint } : {}),
          source: 'prompt',
          policy: 'run',
        });
      } catch {
        // A malformed template is simply not offered; Pi reports its own diagnostics.
      }
    }
  }
  return [...templates.values()];
}

function discoverSkillCommands(cwd: string, agentDir: string): SessionCommandInfo[] {
  try {
    const { skills } = loadSkills({ cwd, agentDir, skillPaths: [], includeDefaults: true });
    return skills
      .filter((skill) => {
        const name = `skill:${skill.name}`;
        return !BUILTIN_NAMES.has(name);
      })
      .map((skill) => ({
        name: `skill:${skill.name}`,
        description: skill.description,
        source: 'skill' as const,
        policy: 'run' as const,
      }));
  } catch {
    return [];
  }
}

/**
 * Discoverable Pi slash commands for a session's working directory. The built-ins are
 * curated here; prompt templates and skills are discovered from the same locations Pi
 * uses for conventional resources. Extension commands are intentionally absent until
 * they can be loaded/inspected without executing extension code in the backend.
 */
export class PiCommandCatalog {
  constructor(private readonly agentDir: string) {}

  async list(cwd: string): Promise<SessionCommandInfo[]> {
    const builtins = builtinCommands();
    const [templates, skills] = await Promise.all([
      discoverPromptTemplates(cwd, this.agentDir),
      Promise.resolve(discoverSkillCommands(cwd, this.agentDir)),
    ]);
    const seen = new Set(builtins.map((command) => command.name));
    const commands = [...builtins];
    for (const command of [...templates, ...skills]) {
      if (seen.has(command.name)) continue;
      seen.add(command.name);
      commands.push(command);
    }
    return commands;
  }

  async find(cwd: string, name: string): Promise<SessionCommandInfo | undefined> {
    return (await this.list(cwd)).find((command) => command.name === name);
  }
}
