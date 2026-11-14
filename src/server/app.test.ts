import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from './app';
import { loadConfig } from './config';

let root: string;
let app: FastifyInstance;
let sessionPath: string;
let projectPath: string;
const fakeHerdr = resolve('test/fixtures/fake-herdr.mjs');
const execFileAsync = promisify(execFile);
const previousEnv = { ...process.env };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'hurrdurr-api-'));
  projectPath = join(root, 'projects', 'demo');
  const sessionDir = join(root, 'sessions', '--demo--');
  sessionPath = join(sessionDir, 'fixture.jsonl');
  await mkdir(projectPath, { recursive: true });
  await mkdir(sessionDir, { recursive: true });
  await writeFile(
    sessionPath,
    `${JSON.stringify({ type: 'session', version: 3, id: 'fixture', timestamp: '2026-01-01T00:00:00.000Z', cwd: projectPath })}\n${JSON.stringify({ type: 'message', id: 'a', parentId: null, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'user', content: 'Hello from fixture', timestamp: 1 } })}\n`,
  );
  process.env.FAKE_HERDR_PANE_ID = 'w1:p1';
  process.env.FAKE_HERDR_CWD = projectPath;
  process.env.FAKE_PI_SESSION = sessionPath;
  process.env.FAKE_HERDR_STATUS = 'idle';
  app = await buildApp(
    loadConfig({
      HERDR_BIN: fakeHerdr,
      PROJECTS_ROOT: join(root, 'projects'),
      PI_AGENT_DIR: join(root),
      PORT: '8787',
    }),
  );
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
  process.env = { ...previousEnv };
});

describe('API integration with isolated Herdr Core', () => {
  it('discovers projects, live sessions, and structured history', async () => {
    const bootstrap = await app.inject({ method: 'GET', url: '/api/bootstrap' });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.headers['cache-control']).toBe('no-store');
    const body = bootstrap.json();
    expect(body.projectsRoot).toBe(join(root, 'projects'));
    expect(body.projects).toEqual([{ name: 'demo', path: projectPath }]);
    expect(body.liveSessions).toHaveLength(1);
    expect(body.historicalSessions).toHaveLength(1);
    expect(body.liveSessions[0]).toMatchObject({
      paneId: 'w1:p1',
      path: sessionPath,
      name: 'Hello from fixture',
      mapping: 'mapped',
      status: 'idle',
    });

    const detail = await app.inject({
      method: 'GET',
      url: `/api/sessions/live/w1%3Ap1?expectedPath=${encodeURIComponent(sessionPath)}`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().items[0]).toMatchObject({ role: 'user' });
  });

  it('returns live working-tree diffs for the session cwd', async () => {
    await execFileAsync('git', ['init', '--quiet', projectPath]);
    await writeFile(join(projectPath, 'new.ts'), 'export const fresh = true;\n');

    const live = await app.inject({
      method: 'GET',
      url: `/api/sessions/live/w1%3Ap1/diff?expectedPath=${encodeURIComponent(sessionPath)}`,
    });
    expect(live.statusCode).toBe(200);
    expect(live.headers['cache-control']).toBe('no-store');
    expect(live.json().patch).toContain('diff --git a/new.ts b/new.ts');
    expect(live.json().patch).toContain('+export const fresh = true;');
    expect(live.json().truncated).toBe(false);

    const history = await app.inject({
      method: 'GET',
      url: `/api/sessions/history/diff?path=${encodeURIComponent(sessionPath)}`,
    });
    expect(history.statusCode).toBe(404);
    expect(history.json().error.code).toBe('not_found');
  });

  it('supports idle prompts and rejects working prompts', async () => {
    const idle = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/prompt',
      payload: { text: 'Continue', expectedPath: sessionPath },
    });
    expect(idle.statusCode).toBe(200);

    process.env.FAKE_HERDR_STATUS = 'working';
    const working = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/prompt',
      payload: { text: 'Continue', expectedPath: sessionPath },
    });
    expect(working.statusCode).toBe(409);
    expect(working.json().error.code).toBe('agent_not_idle');
  });

  it('shows blocked dialogs and sends allowlisted approval keys', async () => {
    process.env.FAKE_HERDR_STATUS = 'blocked';
    const detail = await app.inject({
      method: 'GET',
      url: `/api/sessions/live/w1%3Ap1?expectedPath=${encodeURIComponent(sessionPath)}`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().approval.text).toContain('Fake approval');

    const keys = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/keys',
      payload: { keys: ['1', 'enter'], expectedPath: sessionPath },
    });
    expect(keys.statusCode).toBe(200);
  });

  it('accepts fallback keys before a labeled session ID resolves', async () => {
    delete process.env.FAKE_PI_SESSION;
    process.env.FAKE_PI_SESSION_ID = 'pending-session';
    const detail = await app.inject({ method: 'GET', url: '/api/sessions/live/w1%3Ap1' });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().summary.mapping).toBe('unmapped');
    expect(detail.json().approval.text).toContain('Fake approval');

    const keys = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/keys',
      payload: { keys: ['1', 'enter'] },
    });
    expect(keys.statusCode).toBe(200);
  });

  it('resolves a labeled session ID against the JSONL session header', async () => {
    delete process.env.FAKE_PI_SESSION;
    process.env.FAKE_PI_SESSION_ID = 'fixture';
    const bootstrap = await app.inject({ method: 'GET', url: '/api/bootstrap' });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json().liveSessions[0]).toMatchObject({
      path: sessionPath,
      mapping: 'mapped',
    });

    const detail = await app.inject({
      method: 'GET',
      url: `/api/sessions/live/w1%3Ap1?expectedPath=${encodeURIComponent(sessionPath)}`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().items[0]).toMatchObject({ role: 'user' });
    expect(detail.json().approval).toBeUndefined();
  });

  it('rejects cross-origin mutations and invalid close confirmations', async () => {
    const crossOrigin = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/stop',
      headers: { origin: 'https://attacker.invalid' },
      payload: { expectedPath: sessionPath },
    });
    expect(crossOrigin.statusCode).toBe(403);

    const close = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/close',
      payload: { expectedPath: sessionPath },
    });
    expect(close.statusCode).toBe(400);

    const confirmed = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/close',
      payload: { confirm: true, expectedPath: sessionPath },
    });
    expect(confirmed.statusCode).toBe(200);
  });

  it('creates sessions only in configured projects', async () => {
    const argvLog = join(root, 'herdr-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;
    const created = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { cwd: projectPath, name: 'Fixture session' },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().paneId).toBe('w1:p1');
    const commands = (await readFile(argvLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    const run = commands.find((args) => args[0] === 'run');
    expect(run).toBeDefined();
    const sessionIdIndex = run!.indexOf('--session-id');
    expect(sessionIdIndex).toBeGreaterThanOrEqual(0);
    const sessionId = run![sessionIdIndex + 1];
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(run).toContain(`pi.session.id=${sessionId}`);
    expect(run).toContain('hurrdurr=true');
    expect(run).toContain('hurrdurr.name=Fixture session');

    const rejected = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { cwd: root },
    });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json().error.code).toBe('invalid_project');
  });

  it('resumes historical sessions with an explicit Pi executable', async () => {
    delete process.env.FAKE_PI_SESSION;
    delete process.env.FAKE_PI_SESSION_ID;
    const argvLog = join(root, 'herdr-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;

    const resumed = await app.inject({
      method: 'POST',
      url: '/api/sessions/resume',
      payload: { path: sessionPath },
    });
    expect(resumed.statusCode).toBe(201);
    expect(resumed.json().paneId).toBe('w1:p1');

    const commands = (await readFile(argvLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    const run = commands.find((args) => args[0] === 'run');
    expect(run).toBeDefined();
    const jsonIndex = run!.indexOf('--json');
    expect(run![jsonIndex + 1]).toBe(join(root, 'bin', 'pi'));
    expect(run!.slice(-2)).toEqual(['--session', sessionPath]);
  });
});
