import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';

import {
  CONFIG_DIR_NAME,
  DefaultPackageManager,
  loadSkills,
  parseFrontmatter,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';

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

async function addPromptTemplate(
  path: string,
  templates: Map<string, SessionCommandInfo>,
): Promise<void> {
  const name = basename(path, '.md');
  if (!name || BUILTIN_NAMES.has(name) || templates.has(name)) return;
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
      description: description || 'Prompt template',
      ...(argumentHint ? { argumentHint } : {}),
      source: 'prompt',
      policy: 'run',
    });
  } catch {
    // A malformed template is simply not offered; Pi reports its own diagnostics.
  }
}

/** Handles both resolved `.md` files and directories from the fallback scan. */
async function addPromptResource(
  path: string,
  templates: Map<string, SessionCommandInfo>,
): Promise<void> {
  let info;
  try {
    info = await stat(path);
  } catch {
    return;
  }
  if (info.isFile()) {
    if (path.endsWith('.md')) await addPromptTemplate(path, templates);
    return;
  }
  if (!info.isDirectory()) return;
  let entries;
  try {
    entries = await readdir(path, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.name.endsWith('.md')) continue;
    const file = join(path, entry.name);
    if (!(await isLoadableFile(file, entry.isFile(), entry.isSymbolicLink()))) continue;
    await addPromptTemplate(file, templates);
  }
}

async function promptCommandsFromPaths(paths: string[]): Promise<SessionCommandInfo[]> {
  const templates = new Map<string, SessionCommandInfo>();
  for (const path of paths) await addPromptResource(path, templates);
  return [...templates.values()];
}

/**
 * Skills are exposed as `skill:<name>` commands regardless of `disable-model-invocation`:
 * that flag hides a skill from automatic model selection, not from the user's manual
 * `/skill:name` command (for example `/skill:grill-me`).
 */
function skillCommandsFromSkills(
  skills: ReturnType<typeof loadSkills>['skills'],
): SessionCommandInfo[] {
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
}

/**
 * Use Pi's own package manager resolution so package-provided skills/prompts,
 * `~/.agents/skills`, project `.agents/skills`, and settings-defined paths match Pi's
 * command menu. `onMissing: skip` prevents this read-only discovery from installing
 * packages or touching the network.
 */
async function discoverPiResources(
  cwd: string,
  agentDir: string,
): Promise<{ prompts: SessionCommandInfo[]; skills: SessionCommandInfo[] }> {
  const settingsManager = SettingsManager.create(cwd, agentDir);
  const packageManager = new DefaultPackageManager({
    cwd,
    agentDir,
    settingsManager,
    commandOutput: 'capture',
    builtinExtensions: [],
  });
  const resolved = await packageManager.resolve(async () => 'skip');
  const skillPaths = resolved.skills.filter((resource) => resource.enabled).map((r) => r.path);
  const skills = loadSkills({ cwd, agentDir, skillPaths, includeDefaults: false }).skills;
  const prompts = await promptCommandsFromPaths(
    resolved.prompts.filter((resource) => resource.enabled).map((r) => r.path),
  );
  return { prompts, skills: skillCommandsFromSkills(skills) };
}

/** Fallback when package resolution fails: conventional directories only. */
async function discoverConventionalResources(
  cwd: string,
  agentDir: string,
): Promise<{ prompts: SessionCommandInfo[]; skills: SessionCommandInfo[] }> {
  const prompts = await promptCommandsFromPaths([
    join(agentDir, 'prompts'),
    resolve(cwd, CONFIG_DIR_NAME, 'prompts'),
  ]);
  const skillPaths = [
    join(agentDir, 'skills'),
    join(homedir(), '.agents', 'skills'),
    resolve(cwd, CONFIG_DIR_NAME, 'skills'),
    resolve(cwd, '.agents', 'skills'),
  ];
  const skills = loadSkills({ cwd, agentDir, skillPaths, includeDefaults: false }).skills;
  return { prompts, skills: skillCommandsFromSkills(skills) };
}

/**
 * Discoverable Pi slash commands for a session's working directory. The built-ins are
 * curated here; prompt templates and skills come from Pi's resolved resources (including
 * package skills and `disable-model-invocation` skills). Extension commands are
 * intentionally absent until they can be loaded/inspected without executing extension
 * code in the backend.
 */
export class PiCommandCatalog {
  constructor(private readonly agentDir: string) {}

  async list(cwd: string): Promise<SessionCommandInfo[]> {
    const builtins = builtinCommands();
    let resources;
    try {
      resources = await discoverPiResources(cwd, this.agentDir);
    } catch {
      resources = await discoverConventionalResources(cwd, this.agentDir);
    }
    const seen = new Set(builtins.map((command) => command.name));
    const commands = [...builtins];
    for (const command of [...resources.prompts, ...resources.skills]) {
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
