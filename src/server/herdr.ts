import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { AgentStatus } from '../shared/types';

export class HerdrCommandError extends Error {
  constructor(
    message: string,
    readonly code = 'herdr_command_failed',
  ) {
    super(message);
    this.name = 'HerdrCommandError';
  }
}

export interface AgentSessionRef {
  source: string;
  agent: string;
  kind: 'id' | 'path';
  value: string;
}

export interface HerdrAgent {
  pane_id: string;
  terminal_id: string;
  workspace_id: string;
  tab_id: string;
  agent_status: AgentStatus;
  revision: number;
  name?: string | null;
  /** Explicit name chosen in Hurrdurr; wins over a Pi-derived display name. */
  renameName?: string | null;
  agent?: string | null;
  display_agent?: string | null;
  cwd?: string | null;
  foreground_cwd?: string | null;
  title?: string | null;
  agent_session?: AgentSessionRef | null;
}

export interface HerdrWorkspace {
  workspace_id: string;
  label: string;
}

export interface HerdrSnapshot {
  version: string;
  protocol: number;
  agents: HerdrAgent[];
  workspaces: HerdrWorkspace[];
}

export interface HerdrReadResult {
  text: string;
  truncated: boolean;
  revision: number;
}

export interface HerdrStartResult {
  paneId: string;
  agent: HerdrAgent;
}

interface CoreTerminalSummary {
  address: string;
  agent?: string | null;
  cwd: string;
  name?: string | null;
  state: 'live' | 'finished';
  status?: AgentStatus | null;
  turn: number;
}

interface CoreTerminal extends Omit<CoreTerminalSummary, 'status'> {
  foreground?: { name?: string; cwd?: string; pid?: number } | null;
  labels?: Record<string, string>;
  status?: { app?: string; state?: AgentStatus } | null;
  title?: string | null;
}

interface RunOptions {
  timeoutMs?: number;
  textOk?: boolean;
}

function parseLastJson(value: string): unknown {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    // Core can print a short notification before its JSON response.
  }
  for (const line of trimmed.split(/\r?\n/).reverse()) {
    try {
      return JSON.parse(line) as unknown;
    } catch {
      // Keep looking for the final JSON line.
    }
  }
  return undefined;
}

function errorDetails(value: unknown): { code: string; message?: string } {
  if (!value || typeof value !== 'object') return { code: 'herdr_command_failed' };
  const error = (value as { error?: { code?: unknown; kind?: unknown; message?: unknown } }).error;
  const rawCode = error?.code ?? error?.kind;
  return {
    code: typeof rawCode === 'string' ? rawCode : 'herdr_command_failed',
    message: typeof error?.message === 'string' ? error.message : undefined,
  };
}

function unwrap(value: unknown): unknown {
  if (value && typeof value === 'object' && 'result' in value) {
    return (value as { result: unknown }).result;
  }
  return value;
}

export function piSessionPath(agent: HerdrAgent): string | undefined {
  const ref = agent.agent_session;
  return ref?.agent === 'pi' &&
    ['herdr:pi', 'herdr-core:pi'].includes(ref.source) &&
    ref.kind === 'path'
    ? ref.value
    : undefined;
}

export function piSessionId(agent: HerdrAgent): string | undefined {
  const ref = agent.agent_session;
  return ref?.agent === 'pi' &&
    ['herdr:pi', 'herdr-core:pi'].includes(ref.source) &&
    ref.kind === 'id'
    ? ref.value
    : undefined;
}

export function isPiAgent(agent: HerdrAgent): boolean {
  return [agent.agent, agent.display_agent, agent.agent_session?.agent].some(
    (value) => value?.toLowerCase() === 'pi',
  );
}

async function processEnvironment(procRoot: string, pid: number): Promise<Record<string, string>> {
  try {
    const content = await readFile(join(procRoot, String(pid), 'environ'));
    const result: Record<string, string> = {};
    for (const entry of content.toString().split('\0')) {
      const [key, ...rest] = entry.split('=');
      if (key === 'PI_SESSION_FILE' || key === 'PI_INTERCOM_SESSION_ID') {
        result[key] = rest.join('=');
      }
    }
    return result;
  } catch {
    return {};
  }
}

async function processChildren(procRoot: string, pid: number): Promise<number[]> {
  try {
    const content = await readFile(
      join(procRoot, String(pid), 'task', String(pid), 'children'),
      'utf8',
    );
    return content.trim().split(/\s+/).filter(Boolean).map(Number).filter(Number.isInteger);
  } catch {
    return [];
  }
}

async function discoverPiIdentity(
  procRoot: string,
  rootPid: number,
): Promise<{ paths: Set<string>; ids: Set<string> }> {
  const paths = new Set<string>();
  const ids = new Set<string>();
  const queue = [rootPid];
  const seen = new Set<number>();
  while (queue.length && seen.size < 128) {
    const pid = queue.shift()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    const environment = await processEnvironment(procRoot, pid);
    if (environment.PI_SESSION_FILE) paths.add(environment.PI_SESSION_FILE);
    if (environment.PI_INTERCOM_SESSION_ID) ids.add(environment.PI_INTERCOM_SESSION_ID);
    queue.push(...(await processChildren(procRoot, pid)));
  }
  return { paths, ids };
}

/**
 * Herdr identifies the calling terminal from `HC_TERMINAL_ID`, and `send` from a known
 * terminal delivers a `<hc from=…>` message instead of pasting into the target. Hurrdurr
 * is a remote client, not a terminal: its sends must always paste raw text, because Pi's
 * slash commands (`/name`, `/model`, `/thinking`) are only commands when the editor
 * receives them verbatim. Dropping the caller identity also keeps a backend started from
 * a Herdr pane (`npm run dev`) behaving like the systemd service. Production inherits
 * neither variable, so this changes nothing there.
 */
function herdrEnvironment(): NodeJS.ProcessEnv {
  const { HC_TERMINAL_ID: _terminalId, HC_SCOPE: _scope, ...environment } = process.env;
  return environment;
}

export class HerdrClient {
  constructor(
    private readonly binary = 'herdr-core',
    private readonly resolveSessionId: (id: string) => Promise<string | undefined> = async () =>
      undefined,
    private readonly piBinary = 'pi',
    /** Linux process root; injectable so `/proc` discovery is testable without live pids. */
    private readonly procRoot = '/proc',
  ) {}

  async run<T>(args: string[], options: RunOptions = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const child = spawn(this.binary, args, {
        shell: false,
        windowsHide: true,
        env: herdrEnvironment(),
      });
      let stdout = '';
      let stderr = '';
      let settled = false;

      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        callback();
      };
      const timer = setTimeout(() => {
        child.kill();
        finish(() =>
          reject(new HerdrCommandError(`Herdr Core timed out: ${args.join(' ')}`, 'timeout')),
        );
      }, options.timeoutMs ?? 15_000);
      timer.unref();

      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      child.on('error', (cause) => {
        finish(() =>
          reject(
            new HerdrCommandError(
              `Could not start Herdr Core: ${cause.message}`,
              'herdr_unavailable',
            ),
          ),
        );
      });
      child.on('close', (exitCode) => {
        const parsed = parseLastJson(stdout) ?? parseLastJson(stderr);
        if (parsed && typeof parsed === 'object' && 'error' in parsed) {
          const details = errorDetails(parsed);
          finish(() =>
            reject(
              new HerdrCommandError(
                details.message ?? 'Herdr Core rejected the command.',
                details.code,
              ),
            ),
          );
          return;
        }
        if (exitCode !== 0) {
          const detail = stderr.trim().split(/\r?\n/).at(-1) || `Herdr Core exited ${exitCode}`;
          finish(() => reject(new HerdrCommandError(detail)));
          return;
        }
        if (parsed !== undefined) {
          finish(() => resolve(unwrap(parsed) as T));
        } else if (options.textOk) {
          finish(() => resolve(stdout.trim() as T));
        } else {
          // Every command here is invoked with `--json`, so a successful exit without a
          // JSON payload means Core answered in a shape we cannot interpret. Resolving an
          // empty object instead of rejecting hands callers a fabricated response: the
          // `ls` path then fails downstream on a missing `terminals` array, and `get` builds
          // an agent whose identity fields are silently undefined. Reject and let `app.ts`
          // report a Core protocol failure. Only the command name is included: `args` can
          // carry user prompt text.
          finish(() =>
            reject(
              new HerdrCommandError(
                `Herdr Core returned no JSON output for \`${args[0] ?? 'command'}\`.`,
                'invalid_response',
              ),
            ),
          );
        }
      });
    });
  }

  private async toAgent(terminal: CoreTerminal): Promise<HerdrAgent> {
    let session: AgentSessionRef | undefined;
    const labeledPath = terminal.labels?.['pi.session'];
    const labeledId = terminal.labels?.['pi.session.id'];
    if (labeledPath) {
      session = { source: 'herdr-core:pi', agent: 'pi', kind: 'path', value: labeledPath };
    } else if (labeledId) {
      const path = await this.resolveSessionId(labeledId);
      session = path
        ? { source: 'herdr-core:pi', agent: 'pi', kind: 'path', value: path }
        : { source: 'herdr-core:pi', agent: 'pi', kind: 'id', value: labeledId };
    } else if (terminal.foreground?.pid) {
      const identity = await discoverPiIdentity(this.procRoot, terminal.foreground.pid);
      if (identity.paths.size === 1) {
        session = {
          source: 'herdr-core:pi',
          agent: 'pi',
          kind: 'path',
          value: [...identity.paths][0]!,
        };
      } else if (identity.paths.size === 0 && identity.ids.size === 1) {
        const id = [...identity.ids][0]!;
        const path = await this.resolveSessionId(id);
        session = path
          ? { source: 'herdr-core:pi', agent: 'pi', kind: 'path', value: path }
          : { source: 'herdr-core:pi', agent: 'pi', kind: 'id', value: id };
      }
    }
    return {
      pane_id: terminal.address,
      terminal_id: terminal.address,
      workspace_id: 'core',
      tab_id: 'core',
      agent_status: terminal.status?.state ?? 'unknown',
      revision: terminal.turn,
      name:
        terminal.labels?.['hurrdurr.name'] ?? terminal.labels?.['herdr-pwa.name'] ?? terminal.name,
      renameName: terminal.labels?.['hurrdurr.rename'],
      agent: terminal.agent ?? terminal.foreground?.name ?? terminal.status?.app,
      display_agent: terminal.status?.app ?? terminal.foreground?.name,
      cwd: terminal.cwd,
      foreground_cwd: terminal.foreground?.cwd,
      title: terminal.title,
      agent_session: session,
    };
  }

  async agent(paneId: string): Promise<HerdrAgent> {
    const terminal = await this.run<CoreTerminal>(['get', paneId, '--json']);
    return this.toAgent(terminal);
  }

  async snapshot(): Promise<HerdrSnapshot> {
    const response = await this.run<{ terminals: CoreTerminalSummary[] }>(['ls', '--json']);
    if (!Array.isArray(response.terminals)) {
      throw new HerdrCommandError(
        'Herdr Core returned an invalid terminal list.',
        'invalid_response',
      );
    }
    const live = response.terminals.filter(
      (terminal) => terminal.state === 'live' && terminal.agent === 'pi',
    );
    const agents = await Promise.all(live.map((terminal) => this.agent(terminal.address)));
    return {
      version: 'herdr-core',
      protocol: 1,
      agents,
      workspaces: [{ workspace_id: 'core', label: 'Herdr Core' }],
    };
  }

  async readTerminal(paneId: string, _lines = 100): Promise<HerdrReadResult> {
    const result = await this.run<{ text: string; complete: boolean }>([
      'read',
      paneId,
      '--lines',
      '0',
      '--json',
    ]);
    return { text: result.text, truncated: !result.complete, revision: 0 };
  }

  async prompt(paneId: string, text: string): Promise<void> {
    await this.run(['send', paneId, text, '--json'], { timeoutMs: 70_000 });
  }

  /**
   * Type a command that cannot start a model turn (`/model`, `/thinking`).
   *
   * `send` waits for a quiet period before pasting, and when nothing starts working it
   * waits out its settle timeout (about five seconds) before returning
   * `{started:false}`. That settle is the acknowledgement for a prompt, but a slash
   * command never starts a turn, so there is nothing to settle for; callers use this
   * from a background delivery chain instead of blocking a request on it.
   */
  async fire(paneId: string, text: string): Promise<void> {
    await this.run(['send', paneId, text, '--json'], { timeoutMs: 15_000 });
  }

  /**
   * Persist a display name on the Core terminal. `hurrdurr.rename` is an explicit
   * user override: it outranks names derived from Pi history until the terminal ends.
   */
  async rename(paneId: string, name: string): Promise<void> {
    await this.run(['label', paneId, `hurrdurr.name=${name}`, `hurrdurr.rename=${name}`, '--json']);
  }

  async sendKeys(paneId: string, keys: string[]): Promise<void> {
    await this.run(['keys', paneId, ...keys, '--json']);
  }

  async interrupt(paneId: string): Promise<void> {
    await this.run(['interrupt', paneId, '--json'], { timeoutMs: 15_000 });
  }

  async close(paneId: string): Promise<void> {
    await this.run(['kill', paneId, '--json']);
  }

  async startSession(input: {
    cwd: string;
    label: string;
    agentName: string;
    sessionId?: string;
    piArgs?: string[];
  }): Promise<HerdrStartResult> {
    const args = [
      'run',
      '--bg',
      '--outlive-parent',
      '--no-notify',
      '--name',
      input.agentName,
      '--cwd',
      input.cwd,
      '--label',
      'hurrdurr=true',
      '--label',
      `hurrdurr.name=${input.label}`,
    ];
    const resumeIndex = input.piArgs?.indexOf('--session') ?? -1;
    const resumePath = resumeIndex >= 0 ? input.piArgs?.[resumeIndex + 1] : undefined;
    if (resumePath) args.push('--label', `pi.session=${resumePath}`);
    if (input.sessionId) args.push('--label', `pi.session.id=${input.sessionId}`);
    args.push(
      '--json',
      this.piBinary,
      ...(input.sessionId ? ['--session-id', input.sessionId] : []),
      ...(input.piArgs ?? []),
    );
    const started = await this.run<CoreTerminalSummary>(args, { timeoutMs: 15_000 });
    const paneId = started.address;
    if (!paneId) {
      throw new HerdrCommandError('Herdr Core did not return a terminal ID.', 'invalid_response');
    }
    try {
      await this.run(['wait', paneId, '--timeout', '60', '--json'], { timeoutMs: 65_000 });
      const agent = await this.agent(paneId);
      return { paneId, agent };
    } catch (error) {
      await this.close(paneId).catch(() => undefined);
      throw error;
    }
  }
}
