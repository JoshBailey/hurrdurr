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

describe('loadConfig subagent runs root', () => {
  it('prefers HURRDURR_SUBAGENT_RUNS_ROOT over PI_SUBAGENTS_TEMP_ROOT', () => {
    const config = loadConfig({
      HURRDURR_SUBAGENT_RUNS_ROOT: '/srv/run-state',
      PI_SUBAGENTS_TEMP_ROOT: '/srv/pi-temp',
    });
    expect(config.subagentRunsRoot).toBe('/srv/run-state');
  });

  it('derives async-subagent-runs beneath PI_SUBAGENTS_TEMP_ROOT', () => {
    const config = loadConfig({ PI_SUBAGENTS_TEMP_ROOT: '/srv/pi-temp' });
    expect(config.subagentRunsRoot).toBe(join('/srv/pi-temp', 'async-subagent-runs'));
  });

  it('resolves relative run roots against the current directory', () => {
    const config = loadConfig({ HURRDURR_SUBAGENT_RUNS_ROOT: 'relative-runs' });
    expect(config.subagentRunsRoot).toBe(join(process.cwd(), 'relative-runs'));
  });

  it('ignores empty overrides and falls through to the uid default', () => {
    const uid = process.getuid?.();
    const config = loadConfig({
      HURRDURR_SUBAGENT_RUNS_ROOT: '  ',
      PI_SUBAGENTS_TEMP_ROOT: '',
    });
    expect(config.subagentRunsRoot).toBe(
      uid === undefined
        ? undefined
        : join(tmpdir(), `pi-subagents-uid-${uid}`, 'async-subagent-runs'),
    );
  });

  it('leaves the root undefined on platforms without getuid', () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'getuid');
    Object.defineProperty(process, 'getuid', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      expect(loadConfig({}).subagentRunsRoot).toBeUndefined();
    } finally {
      if (descriptor) Object.defineProperty(process, 'getuid', descriptor);
      else delete (process as { getuid?: unknown }).getuid;
    }
  });
});
