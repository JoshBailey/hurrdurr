import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

export interface AppConfig {
  host: string;
  port: number;
  herdrBin: string;
  projectsRoot: string;
  piAgentDir: string;
  piSessionsDir: string;
  stateDir: string;
  /** Canonical-by-request allowlist for the read-only file endpoint. */
  fileRoots: string[];
  publicOrigin?: string;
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

  return {
    host: env.HOST ?? '127.0.0.1',
    port,
    herdrBin: env.HERDR_BIN ?? 'herdr-core',
    projectsRoot,
    piAgentDir,
    piSessionsDir: join(piAgentDir, 'sessions'),
    stateDir,
    fileRoots: parseFileRoots(env, projectsRoot, stateDir),
    publicOrigin: env.PUBLIC_ORIGIN?.replace(/\/$/, ''),
    production: env.NODE_ENV === 'production',
  };
}
