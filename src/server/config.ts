import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export interface AppConfig {
  host: string;
  port: number;
  herdrBin: string;
  projectsRoot: string;
  piAgentDir: string;
  piSessionsDir: string;
  publicOrigin?: string;
  production: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const home = homedir();
  const piAgentDir = resolve(env.PI_AGENT_DIR ?? join(home, '.pi', 'agent'));
  const port = Number(env.PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT: ${env.PORT}`);
  }

  return {
    host: env.HOST ?? '127.0.0.1',
    port,
    herdrBin: env.HERDR_BIN ?? 'herdr',
    projectsRoot: resolve(env.PROJECTS_ROOT ?? join(home, 'projects')),
    piAgentDir,
    piSessionsDir: join(piAgentDir, 'sessions'),
    publicOrigin: env.PUBLIC_ORIGIN?.replace(/\/$/, ''),
    production: env.NODE_ENV === 'production',
  };
}
