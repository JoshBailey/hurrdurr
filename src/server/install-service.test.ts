import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

const execute = promisify(execFile);
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe('systemd service installer', () => {
  it('generates local configuration from the environment and current clone', async () => {
    const outputDirectory = await mkdtemp(join(tmpdir(), 'hurrdurr-systemd-'));
    temporaryDirectories.push(outputDirectory);
    const script = resolve('scripts/install-service.ts');
    const repositoryRoot = process.cwd();

    await execute(process.execPath, ['--import', 'tsx', script], {
      cwd: repositoryRoot,
      env: {
        ...process.env,
        SYSTEMD_USER_DIR: outputDirectory,
        PROJECTS_ROOT: '/srv/example-projects',
        PI_AGENT_DIR: '/srv/example-pi',
        HURRDURR_STATE_DIR: '/srv/example-hurrdurr-state',
        PUBLIC_ORIGIN: 'https://agent.example.ts.net',
      },
    });

    const unit = await readFile(join(outputDirectory, 'hurrdurr.service'), 'utf8');
    expect(unit).toContain('Description=Hurrdurr Mobile PWA');
    expect(unit).toContain('SyslogIdentifier=hurrdurr');
    expect(unit).toContain(`WorkingDirectory=${repositoryRoot}`);
    expect(unit).toContain('PROJECTS_ROOT=/srv/example-projects');
    expect(unit).toContain('PI_AGENT_DIR=/srv/example-pi');
    expect(unit).toContain('HURRDURR_STATE_DIR=/srv/example-hurrdurr-state');
    expect(unit).toContain('PUBLIC_ORIGIN=https://agent.example.ts.net');
    expect(unit).toContain(`ExecStart=${process.execPath}`);
    expect(unit).not.toMatch(/@[A-Z_]+@/);
  });
});
