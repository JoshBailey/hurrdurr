import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

export interface AppConfig {
  host: string;
  port: number;
  herdrBin: string;
  /** GitHub CLI used when creating new repositories. */
  ghBin: string;
  projectsRoot: string;
  piAgentDir: string;
  piSessionsDir: string;
  stateDir: string;
  /** pi-subagents async run-state root; undefined disables async activity reporting. */
  subagentRunsRoot?: string;
  /** Canonical-by-request allowlist for the read-only file endpoint. */
  fileRoots: string[];
  publicOrigin?: string;
  /** VAPID contact address; push services use it to reach the operator about abuse. */
  pushSubject: string;
  production: boolean;
}

/**
 * Roots the file endpoint may read from. `projectsRoot` and `stateDir` are always
 * included; `HURRDURR_FILE_ROOTS` replaces the extra temporary-directory default
 * so an operator can narrow access instead of only widening it.
 */
function parseFileRoots(env: NodeJS.ProcessEnv, projectsRoot: string, stateDir: string): string[] {
  // An empty value is an explicit choice to expose only the project and state
  // directories; omitting the variable keeps access to the temporary directory.
  const extras =
    env.HURRDURR_FILE_ROOTS === undefined
      ? [tmpdir()]
      : env.HURRDURR_FILE_ROOTS.split(delimiter)
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0)
          .map((entry) => resolve(entry));
  return [...new Set([projectsRoot, stateDir, ...extras])];
}

/**
 * pi-subagents writes run state beneath a deterministic temp root. Honour the same
 * `PI_SUBAGENTS_TEMP_ROOT` override Pi sees so the service reads the artifacts Pi wrote,
 * while `HURRDURR_SUBAGENT_RUNS_ROOT` remains the explicit operator override. Platforms
 * without `process.getuid` have no derivable default, so the reader reports unavailable.
 */
function resolveSubagentRunsRoot(env: NodeJS.ProcessEnv): string | undefined {
  const override = env.HURRDURR_SUBAGENT_RUNS_ROOT?.trim();
  if (override) return resolve(override);
  const piTempRoot = env.PI_SUBAGENTS_TEMP_ROOT?.trim();
  if (piTempRoot) return join(resolve(piTempRoot), 'async-subagent-runs');
  if (typeof process.getuid !== 'function') return undefined;
  return join(tmpdir(), `pi-subagents-uid-${process.getuid()}`, 'async-subagent-runs');
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const home = homedir();
  const piAgentDir = resolve(env.PI_AGENT_DIR ?? join(home, '.pi', 'agent'));
  const stateDir = resolve(
    env.HURRDURR_STATE_DIR ?? join(env.XDG_STATE_HOME ?? join(home, '.local', 'state'), 'hurrdurr'),
  );
  const port = Number(env.PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT: ${env.PORT}`);
  }

  const projectsRoot = resolve(env.PROJECTS_ROOT ?? join(home, 'projects'));
  const subagentRunsRoot = resolveSubagentRunsRoot(env);
  const publicOrigin = env.PUBLIC_ORIGIN?.replace(/\/$/, '');
  const pushSubject =
    env.HURRDURR_PUSH_SUBJECT ?? publicOrigin ?? `mailto:hurrdurr@${env.USER ?? 'localhost'}`;
  if (!/^(mailto:|https:)/.test(pushSubject)) {
    throw new Error('HURRDURR_PUSH_SUBJECT must be a mailto: or https: URL.');
  }

  return {
    host: env.HOST ?? '127.0.0.1',
    port,
    herdrBin: env.HERDR_BIN ?? 'herdr-core',
    ghBin: env.GH_BIN ?? 'gh',
    projectsRoot,
    piAgentDir,
    piSessionsDir: join(piAgentDir, 'sessions'),
    stateDir,
    ...(subagentRunsRoot ? { subagentRunsRoot } : {}),
    fileRoots: parseFileRoots(env, projectsRoot, stateDir),
    publicOrigin,
    pushSubject,
    production: env.NODE_ENV === 'production',
  };
}
