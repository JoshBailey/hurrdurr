import { homedir } from 'node:os';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const repositoryRoot = process.cwd();
const templatePath = join(repositoryRoot, 'systemd', 'hurrdurr.service.template');
const systemdUserDir = resolve(
  process.env.SYSTEMD_USER_DIR ?? join(homedir(), '.config', 'systemd', 'user'),
);

function systemdValue(value: string): string {
  return value
    .replace(/%/g, '%%')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/[\r\n]/g, '');
}

const publicOrigin = process.env.PUBLIC_ORIGIN?.replace(/\/$/, '');
if (publicOrigin) {
  const url = new URL(publicOrigin);
  if (url.protocol !== 'https:' || url.origin !== publicOrigin) {
    throw new Error('PUBLIC_ORIGIN must be an HTTPS origin without a path.');
  }
}

const pushSubject = process.env.HURRDURR_PUSH_SUBJECT;
if (pushSubject !== undefined && !/^(mailto:|https:)/.test(pushSubject)) {
  throw new Error('HURRDURR_PUSH_SUBJECT must be a mailto: or https: URL.');
}

const replacements: Record<string, string> = {
  WORKING_DIRECTORY: repositoryRoot,
  HOST: process.env.HOST ?? '127.0.0.1',
  PORT: process.env.PORT ?? '8787',
  PROJECTS_ROOT: resolve(process.env.PROJECTS_ROOT ?? join(homedir(), 'projects')),
  PI_AGENT_DIR: resolve(process.env.PI_AGENT_DIR ?? join(homedir(), '.pi', 'agent')),
  HURRDURR_STATE_DIR: resolve(
    process.env.HURRDURR_STATE_DIR ??
      join(process.env.XDG_STATE_HOME ?? join(homedir(), '.local', 'state'), 'hurrdurr'),
  ),
  HERDR_BIN: process.env.HERDR_BIN ?? 'herdr-core',
  GH_BIN: process.env.GH_BIN ?? 'gh',
  PUBLIC_ORIGIN_LINE: publicOrigin
    ? `Environment="PUBLIC_ORIGIN=${systemdValue(publicOrigin)}"`
    : '# Optional: Environment="PUBLIC_ORIGIN=https://your-machine.your-tailnet.ts.net"',
  FILE_ROOTS_LINE:
    process.env.HURRDURR_FILE_ROOTS !== undefined
      ? `Environment="HURRDURR_FILE_ROOTS=${systemdValue(process.env.HURRDURR_FILE_ROOTS)}"`
      : '# Optional: Environment="HURRDURR_FILE_ROOTS=/srv/artifacts:/srv/screenshots"',
  PUSH_SUBJECT_LINE:
    pushSubject !== undefined
      ? `Environment="HURRDURR_PUSH_SUBJECT=${systemdValue(pushSubject)}"`
      : '# Optional: Environment="HURRDURR_PUSH_SUBJECT=mailto:you@example.com"',
  PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
  NODE_BINARY: process.execPath,
};

let unit = await readFile(templatePath, 'utf8');
for (const [key, rawValue] of Object.entries(replacements)) {
  const value = key.endsWith('_LINE') ? rawValue : systemdValue(rawValue);
  unit = unit.replaceAll(`@${key}@`, value);
}
if (/@[A-Z_]+@/.test(unit)) {
  throw new Error('Not all systemd template placeholders were replaced.');
}

await mkdir(systemdUserDir, { recursive: true });
const outputPath = join(systemdUserDir, 'hurrdurr.service');
await writeFile(outputPath, unit, { mode: 0o644 });

console.log(`Installed ${outputPath}`);
console.log('Next steps:');
console.log('  systemctl --user daemon-reload');
console.log('  systemctl --user enable --now hurrdurr.service');
