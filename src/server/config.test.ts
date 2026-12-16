import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadConfig } from './config';

describe('loadConfig file roots', () => {
  it('always includes the projects and state directories', () => {
    const config = loadConfig({
      PROJECTS_ROOT: '/srv/projects',
      HURRDURR_STATE_DIR: '/srv/state',
      PI_AGENT_DIR: '/srv/pi',
    });

    expect(config.fileRoots).toContain('/srv/projects');
    expect(config.fileRoots).toContain('/srv/state');
    expect(config.fileRoots).toContain(tmpdir());
  });

  it('replaces the temporary default with configured roots', () => {
    const config = loadConfig({
      PROJECTS_ROOT: '/srv/projects',
      HURRDURR_STATE_DIR: '/srv/state',
      HURRDURR_FILE_ROOTS: ['/srv/artifacts', '/srv/screenshots'].join(delimiter),
    });

    expect(config.fileRoots).toEqual([
      '/srv/projects',
      '/srv/state',
      '/srv/artifacts',
      '/srv/screenshots',
    ]);
    expect(config.fileRoots).not.toContain(tmpdir());
  });

  it('ignores empty entries and deduplicates roots', () => {
    const config = loadConfig({
      PROJECTS_ROOT: '/srv/projects',
      HURRDURR_STATE_DIR: '/srv/projects',
      HURRDURR_FILE_ROOTS: ['', '/srv/artifacts', '  '].join(delimiter),
    });

    expect(config.fileRoots).toEqual(['/srv/projects', '/srv/artifacts']);
  });

  it('treats an empty override as no extra roots', () => {
    const config = loadConfig({
      PROJECTS_ROOT: '/srv/projects',
      HURRDURR_STATE_DIR: '/srv/state',
      HURRDURR_FILE_ROOTS: '',
    });

    expect(config.fileRoots).toEqual(['/srv/projects', '/srv/state']);
  });

  it('resolves relative overrides against the current directory', () => {
    const config = loadConfig({ HURRDURR_FILE_ROOTS: 'relative-artifacts' });

    expect(config.fileRoots).toContain(join(process.cwd(), 'relative-artifacts'));
    expect(config.fileRoots).not.toContain(homedir());
  });
});

describe('loadConfig Herdr binary', () => {
  it('defaults to the supported Herdr Core CLI, not the legacy herdr server', () => {
    // README, .env.example, the systemd template, and docs/feasibility.md all
    // name `herdr-core` as the supported backend and exclude legacy `herdr`.
    expect(loadConfig({}).herdrBin).toBe('herdr-core');
  });

  it('honors an explicit HERDR_BIN override', () => {
    expect(loadConfig({ HERDR_BIN: '/opt/bin/herdr-core' }).herdrBin).toBe('/opt/bin/herdr-core');
  });
});

describe('loadConfig GitHub CLI binary', () => {
  it('defaults to gh and honors an explicit GH_BIN override', () => {
    expect(loadConfig({}).ghBin).toBe('gh');
    expect(loadConfig({ GH_BIN: '/opt/bin/gh' }).ghBin).toBe('/opt/bin/gh');
  });
});
