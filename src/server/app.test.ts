import { execFile } from 'node:child_process';
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_SESSION_CLEANUP } from '../shared/types';
import { buildApp } from './app';
import { loadConfig } from './config';

// Push delivery is injected so no test ever reaches a real push service.
const pushSender = vi.hoisted(() => vi.fn());

let root: string;
let app: FastifyInstance;
let sessionPath: string;
let projectPath: string;
let fakeGh: string;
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
  await execFileAsync('git', ['init', '--quiet', projectPath]);
  await execFileAsync('git', ['-C', projectPath, 'config', 'user.email', 'tests@example.invalid']);
  await execFileAsync('git', ['-C', projectPath, 'config', 'user.name', 'Hurrdurr Tests']);
  await writeFile(join(projectPath, 'base.txt'), 'base\n');
  await writeFile(join(projectPath, '.gitignore'), 'node_modules/\n');
  await execFileAsync('git', ['-C', projectPath, 'add', '.']);
  await execFileAsync('git', ['-C', projectPath, 'commit', '--quiet', '-m', 'base']);
  await writeFile(
    sessionPath,
    `${JSON.stringify({ type: 'session', version: 3, id: 'fixture', timestamp: '2026-01-01T00:00:00.000Z', cwd: projectPath })}\n${JSON.stringify({ type: 'message', id: 'a', parentId: null, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'user', content: 'Hello from fixture', timestamp: 1 } })}\n`,
  );
  fakeGh = join(root, 'bin', 'gh');
  await mkdir(dirname(fakeGh), { recursive: true });
  await writeFile(
    fakeGh,
    `#!/bin/sh
if [ -n "$FAKE_GH_LOG" ]; then printf '%s\\n' "$*" >> "$FAKE_GH_LOG"; fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then echo "JoshBailey"; exit 0; fi
exit 0
`,
    { mode: 0o755 },
  );
  process.env.FAKE_HERDR_PANE_ID = 'w1:p1';
  process.env.FAKE_HERDR_CWD = projectPath;
  process.env.FAKE_PI_SESSION = sessionPath;
  process.env.FAKE_HERDR_STATUS = 'idle';
  pushSender.mockReset().mockResolvedValue(undefined);
  app = await buildApp(
    loadConfig({
      HERDR_BIN: fakeHerdr,
      GH_BIN: fakeGh,
      PROJECTS_ROOT: join(root, 'projects'),
      PI_AGENT_DIR: join(root),
      PI_SUBAGENTS_TEMP_ROOT: join(root, 'pi-subagents'),
      HURRDURR_STATE_DIR: join(root, 'state'),
      HURRDURR_FILE_ROOTS: join(root, 'file-roots'),
      PORT: '8787',
    }),
    { sendPush: pushSender },
  );
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
  process.env = { ...previousEnv };
});

function subagentRunsRoot(): string {
  return join(root, 'pi-subagents', 'async-subagent-runs');
}

async function writeSubagentRun(runId: string, status: Record<string, unknown>): Promise<void> {
  const directory = join(subagentRunsRoot(), runId);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'status.json'), JSON.stringify(status));
}

async function markSubagentRunActive(runId: string): Promise<void> {
  await mkdir(join(subagentRunsRoot(), '.active-runs'), { recursive: true });
  await writeFile(join(subagentRunsRoot(), '.active-runs', runId), '');
}

async function writeSubagentTranscript(runId: string): Promise<void> {
  const entries = [
    {
      type: 'session',
      version: 3,
      id: 'fixture',
      timestamp: '2026-01-01T00:00:00.000Z',
      cwd: projectPath,
    },
    {
      type: 'message',
      id: 'a',
      parentId: null,
      timestamp: '2026-01-01T00:00:01.000Z',
      message: { role: 'user', content: 'Launch the workflow', timestamp: 1 },
    },
    {
      type: 'message',
      id: 'b',
      parentId: 'a',
      timestamp: '2026-01-01T00:00:02.000Z',
      message: {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'call-1', name: 'subagent', arguments: { agent: 'workflow' } },
        ],
        timestamp: 2,
      },
    },
    {
      type: 'message',
      id: 'c',
      parentId: 'b',
      timestamp: '2026-01-01T00:00:03.000Z',
      message: {
        role: 'toolResult',
        toolCallId: 'call-1',
        toolName: 'subagent',
        content: [{ type: 'text', text: 'Started detached run.' }],
        details: { asyncId: runId, runId },
        isError: false,
        timestamp: 3,
      },
    },
  ];
  await writeFile(sessionPath, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
}

/** Parent transcript whose only counted usage is one assistant turn, plus an async launch. */
async function writeCostTranscript(runId: string, waitCollected: boolean): Promise<void> {
  const parentUsage = {
    input: 1_000,
    output: 100,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    totalTokens: 1_100,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.1 },
  };
  const childUsage = {
    input: 2_000,
    output: 300,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 2_300,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.05 },
  };
  const entries: unknown[] = [
    {
      type: 'session',
      version: 3,
      id: 'fixture',
      timestamp: '2026-01-01T00:00:00.000Z',
      cwd: projectPath,
    },
    {
      type: 'message',
      id: 'a',
      parentId: null,
      timestamp: '2026-01-01T00:00:01.000Z',
      message: { role: 'user', content: 'Launch a worker', timestamp: 1 },
    },
    {
      type: 'message',
      id: 'b',
      parentId: 'a',
      timestamp: '2026-01-01T00:00:02.000Z',
      message: {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: 'call-1', name: 'subagent', arguments: { agent: 'worker' } },
        ],
        usage: parentUsage,
        timestamp: 2,
      },
    },
    {
      type: 'message',
      id: 'c',
      parentId: 'b',
      timestamp: '2026-01-01T00:00:03.000Z',
      message: {
        role: 'toolResult',
        toolCallId: 'call-1',
        toolName: 'subagent',
        content: [{ type: 'text', text: 'Started detached run.' }],
        details: { asyncId: runId, runId },
        isError: false,
        timestamp: 3,
      },
    },
  ];
  if (waitCollected) {
    entries.push(
      {
        type: 'message',
        id: 'd',
        parentId: 'c',
        timestamp: '2026-01-01T00:00:04.000Z',
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'call-2', name: 'bg_wait', arguments: {} }],
          timestamp: 4,
        },
      },
      {
        type: 'message',
        id: 'e',
        parentId: 'd',
        timestamp: '2026-01-01T00:00:05.000Z',
        message: {
          role: 'toolResult',
          toolCallId: 'call-2',
          toolName: 'bg_wait',
          content: [{ type: 'text', text: '1 complete' }],
          usage: childUsage,
          details: {
            mode: 'management',
            results: [],
            completions: [
              {
                runId,
                results: [
                  {
                    runId,
                    agent: 'worker',
                    usage: {
                      input: 2_000,
                      output: 300,
                      cacheRead: 0,
                      cacheWrite: 0,
                      cost: 0.05,
                      turns: 3,
                    },
                  },
                ],
              },
            ],
          },
          isError: false,
          timestamp: 5,
        },
      },
    );
  }
  await writeFile(sessionPath, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
}

describe('API integration with isolated Herdr Core', () => {
  it('discovers projects and live sessions without duplicating them in history', async () => {
    const bootstrap = await app.inject({ method: 'GET', url: '/api/bootstrap' });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.headers['cache-control']).toBe('no-store');
    const body = bootstrap.json();
    expect(body.projectsRoot).toBe(join(root, 'projects'));
    expect(body.projects).toEqual([{ name: 'demo', path: projectPath }]);
    expect(body.liveSessions).toHaveLength(1);
    expect(body.historicalSessions).toHaveLength(0);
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

  it('creates a GitHub-backed project beneath PROJECTS_ROOT', async () => {
    const remotesRoot = join(root, 'remotes');
    const bare = join(remotesRoot, 'JoshBailey', 'fresh.git');
    await mkdir(dirname(bare), { recursive: true });
    await execFileAsync('git', ['init', '--bare', '--quiet', bare]);
    process.env.GIT_CONFIG_COUNT = '1';
    process.env.GIT_CONFIG_KEY_0 = `url.${remotesRoot}/.insteadOf`;
    process.env.GIT_CONFIG_VALUE_0 = 'git@github.com:';
    process.env.GIT_AUTHOR_NAME = 'Hurrdurr Tests';
    process.env.GIT_AUTHOR_EMAIL = 'tests@example.invalid';
    process.env.GIT_COMMITTER_NAME = 'Hurrdurr Tests';
    process.env.GIT_COMMITTER_EMAIL = 'tests@example.invalid';
    const ghLog = join(root, 'gh-project.log');
    process.env.FAKE_GH_LOG = ghLog;

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'bad name' },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.code).toBe('invalid_request');

    const existing = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'demo' },
    });
    expect(existing.statusCode).toBe(409);
    expect(existing.json().error.code).toBe('repository_exists');

    const created = await app.inject({
      method: 'POST',
      url: '/api/projects',
      payload: { name: 'fresh', visibility: 'public' },
    });
    expect(created.statusCode).toBe(201);
    const projectPathFresh = join(await realpath(join(root, 'projects')), 'fresh');
    expect(created.json()).toEqual({
      ok: true,
      project: { name: 'fresh', path: projectPathFresh },
    });

    const bootstrap = await app.inject({ method: 'GET', url: '/api/bootstrap' });
    expect(bootstrap.json().projects).toEqual([
      { name: 'demo', path: projectPath },
      { name: 'fresh', path: projectPathFresh },
    ]);
    const remote = await execFileAsync('git', [
      '-C',
      projectPathFresh,
      'config',
      '--get',
      'remote.origin.url',
    ]);
    expect(remote.stdout.trim()).toBe('git@github.com:JoshBailey/fresh.git');
    const upstream = await execFileAsync('git', [
      '-C',
      projectPathFresh,
      'rev-parse',
      '--abbrev-ref',
      '--symbolic-full-name',
      '@{u}',
    ]);
    expect(upstream.stdout.trim()).toBe('origin/main');
    expect(await readFile(ghLog, 'utf8')).toContain('repo create JoshBailey/fresh --public');
  });

  it('rejects misleading diffs for legacy shared-checkout sessions', async () => {
    await writeFile(join(projectPath, 'new.ts'), 'export const fresh = true;\n');

    const live = await app.inject({
      method: 'GET',
      url: `/api/sessions/live/w1%3Ap1/diff?expectedPath=${encodeURIComponent(sessionPath)}`,
    });
    expect(live.statusCode).toBe(409);
    expect(live.headers['cache-control']).toBe('no-store');
    expect(live.json().error.code).toBe('session_diff_unavailable');
    expect(live.json().patch).toBeUndefined();

    const history = await app.inject({
      method: 'GET',
      url: `/api/sessions/history/diff?path=${encodeURIComponent(sessionPath)}`,
    });
    expect(history.statusCode).toBe(409);
    expect(history.json().error.code).toBe('session_diff_unavailable');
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

  it('exposes the Pi command catalog and blocks command-shaped prompts', async () => {
    await mkdir(join(root, 'prompts'), { recursive: true });
    await writeFile(
      join(root, 'prompts', 'review.md'),
      ['---', 'description: Review a change', 'argument-hint: "[focus]"', '---', 'Review it.'].join(
        '\n',
      ),
    );
    const argvLog = join(root, 'command-guard-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;

    const catalog = await app.inject({
      method: 'GET',
      url: `/api/sessions/live/w1%3Ap1/commands?expectedPath=${encodeURIComponent(sessionPath)}`,
    });
    expect(catalog.statusCode).toBe(200);
    expect(
      catalog.json().commands.find((command: { name: string }) => command.name === 'review'),
    ).toMatchObject({
      source: 'prompt',
      policy: 'run',
      description: 'Review a change',
      argumentHint: '[focus]',
    });
    expect(
      catalog.json().commands.find((command: { name: string }) => command.name === 'quit'),
    ).toMatchObject({ policy: 'unavailable' });

    for (const [text, code] of [
      ['/name hijacked', 'command_requires_command_route'],
      ['!touch should-not-run', 'shell_command_not_allowed'],
    ] as const) {
      const rejected = await app.inject({
        method: 'POST',
        url: '/api/sessions/live/w1%3Ap1/prompt',
        payload: { text, expectedPath: sessionPath },
      });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json().error.code).toBe(code);
    }
    const invoked = (await readFile(argvLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[])
      .filter((args) => args[0] === 'send');
    expect(invoked).toEqual([]);
  });

  it('exposes the same command catalog for a project before a session exists', async () => {
    await mkdir(join(projectPath, '.pi', 'prompts'), { recursive: true });
    await writeFile(
      join(projectPath, '.pi', 'prompts', 'review.md'),
      [
        '---',
        'description: Review project changes',
        'argument-hint: "[focus]"',
        '---',
        'Review it.',
      ].join('\n'),
    );
    await mkdir(join(projectPath, '.agents', 'skills', 'release-notes'), { recursive: true });
    await writeFile(
      join(projectPath, '.agents', 'skills', 'release-notes', 'SKILL.md'),
      ['---', 'name: release-notes', 'description: Draft release notes', '---', '# Notes'].join(
        '\n',
      ),
    );
    const argvLog = join(root, 'project-commands-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;

    const project = await app.inject({
      method: 'GET',
      url: `/api/projects/commands?path=${encodeURIComponent(projectPath)}`,
    });
    expect(project.statusCode).toBe(200);
    const commands = project.json().commands;
    expect(commands.find((command: { name: string }) => command.name === 'compact')).toMatchObject({
      source: 'builtin',
      policy: 'confirm',
    });
    expect(commands.find((command: { name: string }) => command.name === 'review')).toMatchObject({
      source: 'prompt',
      policy: 'run',
      description: 'Review project changes',
      argumentHint: '[focus]',
    });
    expect(
      commands.find((command: { name: string }) => command.name === 'skill:release-notes'),
    ).toMatchObject({ source: 'skill', policy: 'run', description: 'Draft release notes' });
    // Project discovery is offline: it must not call Herdr Core at all.
    await expect(stat(argvLog)).rejects.toMatchObject({ code: 'ENOENT' });

    const live = await app.inject({
      method: 'GET',
      url: `/api/sessions/live/w1%3Ap1/commands?expectedPath=${encodeURIComponent(sessionPath)}`,
    });
    expect(live.statusCode).toBe(200);
    for (const name of ['compact', 'review', 'skill:release-notes']) {
      expect(commands.find((command: { name: string }) => command.name === name)).toEqual(
        live.json().commands.find((command: { name: string }) => command.name === name),
      );
    }
  });

  it('rejects missing, nested, and outside-root project command paths', async () => {
    await mkdir(join(projectPath, 'nested'), { recursive: true });

    const missing = await app.inject({
      method: 'GET',
      url: `/api/projects/commands?path=${encodeURIComponent(join(projectPath, 'missing'))}`,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('project_not_found');

    const nested = await app.inject({
      method: 'GET',
      url: `/api/projects/commands?path=${encodeURIComponent(join(projectPath, 'nested'))}`,
    });
    expect(nested.statusCode).toBe(400);
    expect(nested.json().error.code).toBe('invalid_project');

    const outside = await app.inject({
      method: 'GET',
      url: `/api/projects/commands?path=${encodeURIComponent(root)}`,
    });
    expect(outside.statusCode).toBe(400);
    expect(outside.json().error.code).toBe('invalid_project');

    const missingParam = await app.inject({ method: 'GET', url: '/api/projects/commands' });
    expect(missingParam.statusCode).toBe(400);
  });

  it('runs structured commands with confirmation and policy gates', async () => {
    await mkdir(join(root, 'prompts'), { recursive: true });
    await writeFile(join(root, 'prompts', 'review.md'), 'Review this change.\n');
    const argvLog = join(root, 'command-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;

    const unconfirmed = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/command',
      payload: { name: 'compact', argument: 'keep decisions', expectedPath: sessionPath },
    });
    expect(unconfirmed.statusCode).toBe(400);
    expect(unconfirmed.json().error.code).toBe('confirmation_required');

    const confirmed = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/command',
      payload: {
        name: 'compact',
        argument: 'keep decisions',
        confirm: true,
        expectedPath: sessionPath,
      },
    });
    expect(confirmed.statusCode).toBe(200);

    const unavailable = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/command',
      payload: { name: 'quit', expectedPath: sessionPath },
    });
    expect(unavailable.statusCode).toBe(400);
    expect(unavailable.json().error.code).toBe('command_unavailable');

    const unknown = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/command',
      payload: { name: 'mystery', expectedPath: sessionPath },
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().error.code).toBe('unknown_command');

    const template = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/command',
      payload: { name: 'review', argument: 'the diff', expectedPath: sessionPath },
    });
    expect(template.statusCode).toBe(200);

    let sent: string[] = [];
    await expect
      .poll(
        async () => {
          sent = (await readFile(argvLog, 'utf8'))
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as string[])
            .filter((args) => args[0] === 'send')
            .flatMap((args) => (args[2] ? [args[2]] : []));
          return sent;
        },
        { timeout: 5_000 },
      )
      .toEqual(expect.arrayContaining(['/compact keep decisions', '/review the diff']));
  });

  it('renames a live session through Pi and Core labels', async () => {
    const argvLog = join(root, 'herdr-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;

    const response = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/name',
      payload: { name: '  Renamed fixture  ', expectedPath: sessionPath },
    });

    expect(response.statusCode).toBe(200);
    const commands = (await readFile(argvLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    expect(commands.find((args) => args[0] === 'send')?.[2]).toBe('/name Renamed fixture');
    expect(commands.find((args) => args[0] === 'label')).toEqual([
      'label',
      'w1:p1',
      'hurrdurr.name=Renamed fixture',
      'hurrdurr.rename=Renamed fixture',
      '--json',
    ]);
  });

  it('changes a live model and effort through Pi slash commands', async () => {
    const argvLog = join(root, 'herdr-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;
    // `PI_AGENT_DIR` points at this temporary root, so the model catalog is a scripted
    // `pi --list-models --offline` instead of the real Pi installation.
    await mkdir(join(root, 'bin'), { recursive: true });
    await writeFile(
      join(root, 'bin', 'pi'),
      [
        '#!/bin/sh',
        'echo "provider    model                       context  max-out  thinking  images"',
        'echo "openrouter  anthropic/claude-sonnet-5  1M       128K     yes       yes"',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    const response = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/model',
      payload: {
        model: 'openrouter/anthropic/claude-sonnet-5',
        thinkingLevel: 'high',
        expectedPath: sessionPath,
      },
    });

    expect(response.statusCode).toBe(200);
    // The API answers as soon as validation passes; the commands are typed by a
    // background chain, so poll the fake Core's argv log until both arrive.
    let sent: string[] = [];
    await expect
      .poll(
        async () => {
          sent = (await readFile(argvLog, 'utf8'))
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as string[])
            .filter((args) => args[0] === 'send')
            .flatMap((args) => (args[2] ? [args[2]] : []));
          return sent.length;
        },
        { timeout: 5_000 },
      )
      .toBe(2);
    expect(sent).toEqual(['/model openrouter/anthropic/claude-sonnet-5', '/thinking high']);
  });

  it('rejects model changes that Pi cannot select exactly', async () => {
    const argvLog = join(root, 'herdr-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;
    await mkdir(join(root, 'bin'), { recursive: true });
    await writeFile(
      join(root, 'bin', 'pi'),
      [
        '#!/bin/sh',
        'echo "provider    model                       context  max-out  thinking  images"',
        'echo "openrouter  anthropic/claude-sonnet-5  1M       128K     yes       yes"',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );

    const fuzzy = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/model',
      payload: { model: 'sonnet', expectedPath: sessionPath },
    });
    expect(fuzzy.statusCode).toBe(400);
    expect(fuzzy.json().error.code).toBe('unknown_model');

    const unknownLevel = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/model',
      payload: { thinkingLevel: 'enormous', expectedPath: sessionPath },
    });
    expect(unknownLevel.statusCode).toBe(400);
    expect(unknownLevel.json().error.code).toBe('invalid_request');

    process.env.FAKE_HERDR_STATUS = 'working';
    const busy = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/model',
      payload: { thinkingLevel: 'low', expectedPath: sessionPath },
    });
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error.code).toBe('agent_not_idle');
  });

  it('reads and updates Pi default model and thinking level settings', async () => {
    await mkdir(join(root, 'bin'), { recursive: true });
    await writeFile(
      join(root, 'bin', 'pi'),
      [
        '#!/bin/sh',
        'echo "provider    model                       context  max-out  thinking  images"',
        'echo "openrouter  anthropic/claude-sonnet-5  1M       128K     yes       yes"',
        'echo "openrouter  z-ai/glm-latest            1M       943.7K   yes       no"',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    const settingsPath = join(root, 'settings.json');
    const searxng = { url: 'http://127.0.0.1:8080', apiKey: 'searxng-raw-secret' };
    const subagents = {
      defaultModel: 'z-ai/glm-latest',
      defaultProvider: 'openrouter',
      defaultThinking: 'medium',
      maxThinking: 'high',
      disableThinking: false,
      modelScope: 'all',
      agentOverrides: {
        reviewer: { model: 'anthropic/claude-sonnet-5', thinking: 'high', disabled: false },
      },
    };
    await writeFile(
      settingsPath,
      JSON.stringify({
        theme: 'dark',
        packages: ['npm:pi-subagents'],
        defaultProvider: 'openrouter',
        defaultModel: 'z-ai/glm-latest',
        defaultThinkingLevel: 'low',
        searxng,
        subagents,
      }),
    );

    const initial = await app.inject({ method: 'GET', url: '/api/settings' });
    expect(initial.statusCode).toBe(200);
    const initialBody = initial.json();
    expect(initialBody).toEqual({
      defaults: { model: 'openrouter/z-ai/glm-latest', thinkingLevel: 'low' },
      info: {
        subagents: {
          defaultModel: 'z-ai/glm-latest',
          defaultProvider: 'openrouter',
          defaultThinking: 'medium',
          maxThinking: 'high',
          disableThinking: false,
          overrides: [
            {
              agent: 'reviewer',
              model: 'anthropic/claude-sonnet-5',
              defaultProvider: null,
              thinking: 'high',
              extra: [{ key: 'disabled', value: false }],
            },
          ],
          extra: [{ key: 'modelScope', value: 'all' }],
        },
        entries: [
          { key: 'theme', value: 'dark' },
          { key: 'packages', value: ['npm:pi-subagents'] },
          { key: 'searxng', value: { url: 'http://127.0.0.1:8080', apiKey: '[redacted]' } },
        ],
      },
    });
    expect(initial.body).not.toContain('searxng-raw-secret');

    const updated = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: {
        defaultModel: 'openrouter/anthropic/claude-sonnet-5',
        defaultThinkingLevel: 'high',
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toEqual({
      defaults: {
        model: 'openrouter/anthropic/claude-sonnet-5',
        thinkingLevel: 'high',
      },
      info: initialBody.info,
    });
    expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual({
      theme: 'dark',
      packages: ['npm:pi-subagents'],
      defaultProvider: 'openrouter',
      defaultModel: 'anthropic/claude-sonnet-5',
      defaultThinkingLevel: 'high',
      searxng,
      subagents,
    });

    const cleared = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { defaultModel: null, defaultThinkingLevel: null },
    });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).toEqual({
      defaults: { model: null, thinkingLevel: null },
      info: initialBody.info,
    });
    const clearedFile = JSON.parse(await readFile(settingsPath, 'utf8'));
    expect(clearedFile.theme).toBe('dark');
    expect(clearedFile.packages).toEqual(['npm:pi-subagents']);
    expect(clearedFile.searxng).toEqual(searxng);
    expect(clearedFile.subagents).toEqual(subagents);
    expect(clearedFile.defaultProvider).toBeUndefined();
    expect(clearedFile.defaultModel).toBeUndefined();
    expect(clearedFile.defaultThinkingLevel).toBeUndefined();
  });

  it('rejects non-catalog default models and malformed Pi settings', async () => {
    const settingsPath = join(root, 'settings.json');
    const unavailable = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { defaultModel: 'openrouter/anthropic/claude-sonnet-5' },
    });
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.json().error.code).toBe('model_catalog_unavailable');

    const unavailableSubagent = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { subagents: { defaultModel: 'z-ai/glm-latest' } },
    });
    expect(unavailableSubagent.statusCode).toBe(503);
    expect(unavailableSubagent.json().error.code).toBe('model_catalog_unavailable');

    await writeFile(settingsPath, '{not json');
    const malformedRead = await app.inject({ method: 'GET', url: '/api/settings' });
    expect(malformedRead.statusCode).toBe(409);
    expect(malformedRead.json().error.code).toBe('settings_invalid');

    await writeFile(settingsPath, JSON.stringify({ theme: 'dark' }));
    await mkdir(join(root, 'bin'), { recursive: true });
    await writeFile(
      join(root, 'bin', 'pi'),
      '#!/bin/sh\nprintf "provider  model  context\\nopenrouter  z-ai/glm-latest  1M\\n"\n',
      { mode: 0o755 },
    );
    const unknown = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { defaultModel: 'openrouter/not-in-catalog' },
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json().error.code).toBe('unknown_model');
    expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual({ theme: 'dark' });
  });

  it('updates subagent settings while preserving read-only blocks and redacted values', async () => {
    await mkdir(join(root, 'bin'), { recursive: true });
    await writeFile(
      join(root, 'bin', 'pi'),
      [
        '#!/bin/sh',
        'echo "provider    model                       context  max-out  thinking  images"',
        'echo "openrouter  anthropic/claude-sonnet-5  1M       128K     yes       yes"',
        'echo "openrouter  z-ai/glm-latest            1M       943.7K   yes       no"',
        'echo "anthropic   claude-sonnet-5            1M       128K     yes       yes"',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    const settingsPath = join(root, 'settings.json');
    const searxng = { url: 'http://127.0.0.1:8080', apiKey: 'searxng-raw-secret' };
    const subagentSecret = 'subagent-raw-secret';
    const initialSettings = {
      theme: 'dark',
      packages: ['npm:pi-subagents'],
      defaultProvider: 'openrouter',
      defaultModel: 'z-ai/glm-latest',
      defaultThinkingLevel: 'low',
      searxng,
      subagents: {
        defaultModel: 'z-ai/glm-latest',
        defaultProvider: 'openrouter',
        defaultThinking: 'medium',
        maxThinking: 'high',
        disableThinking: false,
        modelScope: 'all',
        commandSource: '!op read op://vault/subagent',
        agentOverrides: {
          reviewer: {
            model: 'anthropic/claude-sonnet-5',
            thinking: 'high',
            disabled: false,
            tools: ['read', 'bash'],
            apiToken: subagentSecret,
          },
        },
      },
    };
    await writeFile(settingsPath, JSON.stringify(initialSettings));

    const combined = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: {
        defaultModel: 'openrouter/anthropic/claude-sonnet-5',
        defaultThinkingLevel: 'high',
        subagents: {
          defaultModel: 'anthropic/claude-sonnet-5',
          defaultProvider: 'openrouter',
          defaultThinking: 'high',
          maxThinking: 'xhigh',
          disableThinking: true,
          overrides: [
            {
              agent: 'reviewer',
              model: 'z-ai/glm-latest',
              defaultProvider: 'openrouter',
              thinking: false,
            },
            {
              agent: 'architect',
              model: 'anthropic/claude-sonnet-5',
              defaultProvider: 'openrouter',
              thinking: 'low',
            },
          ],
        },
      },
    });
    expect(combined.statusCode).toBe(200);
    const combinedBody = combined.json();
    expect(combinedBody.defaults).toEqual({
      model: 'openrouter/anthropic/claude-sonnet-5',
      thinkingLevel: 'high',
    });
    expect(combinedBody.info).toEqual({
      subagents: {
        defaultModel: 'anthropic/claude-sonnet-5',
        defaultProvider: 'openrouter',
        defaultThinking: 'high',
        maxThinking: 'xhigh',
        disableThinking: true,
        overrides: [
          {
            agent: 'architect',
            model: 'anthropic/claude-sonnet-5',
            defaultProvider: 'openrouter',
            thinking: 'low',
            extra: [],
          },
          {
            agent: 'reviewer',
            model: 'z-ai/glm-latest',
            defaultProvider: 'openrouter',
            thinking: false,
            extra: [
              { key: 'disabled', value: false },
              { key: 'tools', value: ['read', 'bash'] },
              { key: 'apiToken', value: '[redacted]' },
            ],
          },
        ],
        extra: [
          { key: 'modelScope', value: 'all' },
          { key: 'commandSource', value: '[redacted]' },
        ],
      },
      entries: [
        { key: 'theme', value: 'dark' },
        { key: 'packages', value: ['npm:pi-subagents'] },
        { key: 'searxng', value: { url: 'http://127.0.0.1:8080', apiKey: '[redacted]' } },
      ],
    });
    expect(combined.body).not.toContain('searxng-raw-secret');
    expect(combined.body).not.toContain(subagentSecret);
    expect(combined.body).not.toContain('!op read');

    const saved = JSON.parse(await readFile(settingsPath, 'utf8'));
    expect(saved.theme).toBe('dark');
    expect(saved.packages).toEqual(['npm:pi-subagents']);
    expect(saved.searxng).toEqual(searxng);
    expect(saved.subagents.modelScope).toBe('all');
    expect(saved.subagents.commandSource).toBe('!op read op://vault/subagent');
    expect(saved.subagents.agentOverrides.reviewer).toEqual({
      model: 'z-ai/glm-latest',
      thinking: false,
      defaultProvider: 'openrouter',
      disabled: false,
      tools: ['read', 'bash'],
      apiToken: subagentSecret,
    });

    const subagentOnly = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: {
        subagents: {
          defaultModel: null,
          maxThinking: null,
          overrides: [
            { agent: 'architect', remove: true },
            { agent: 'reviewer', defaultProvider: null, thinking: 'low' },
          ],
        },
      },
    });
    expect(subagentOnly.statusCode).toBe(200);
    const subagentBody = subagentOnly.json();
    expect(subagentBody.defaults).toEqual({
      model: 'openrouter/anthropic/claude-sonnet-5',
      thinkingLevel: 'high',
    });
    expect(subagentBody.info.subagents).toEqual({
      defaultModel: null,
      defaultProvider: 'openrouter',
      defaultThinking: 'high',
      maxThinking: null,
      disableThinking: true,
      overrides: [
        {
          agent: 'reviewer',
          model: 'z-ai/glm-latest',
          defaultProvider: null,
          thinking: 'low',
          extra: [
            { key: 'disabled', value: false },
            { key: 'tools', value: ['read', 'bash'] },
            { key: 'apiToken', value: '[redacted]' },
          ],
        },
      ],
      extra: [
        { key: 'modelScope', value: 'all' },
        { key: 'commandSource', value: '[redacted]' },
      ],
    });
    const savedAfter = JSON.parse(await readFile(settingsPath, 'utf8'));
    expect(savedAfter.subagents.defaultModel).toBeUndefined();
    expect(savedAfter.subagents.maxThinking).toBeUndefined();
    expect(savedAfter.subagents.agentOverrides.architect).toBeUndefined();
    expect(savedAfter.subagents.agentOverrides.reviewer.defaultProvider).toBeUndefined();
    expect(savedAfter.subagents.agentOverrides.reviewer.disabled).toBe(false);
    expect(savedAfter.subagents.agentOverrides.reviewer.tools).toEqual(['read', 'bash']);
    expect(savedAfter.subagents.agentOverrides.reviewer.apiToken).toBe(subagentSecret);
    expect(savedAfter.subagents.commandSource).toBe('!op read op://vault/subagent');

    const removedLast = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { subagents: { overrides: [{ agent: 'reviewer', remove: true }] } },
    });
    expect(removedLast.statusCode).toBe(200);
    expect(removedLast.json().info.subagents.overrides).toEqual([]);
    const savedFinal = JSON.parse(await readFile(settingsPath, 'utf8'));
    expect(savedFinal.subagents.agentOverrides).toBeUndefined();
    expect(savedFinal.subagents.modelScope).toBe('all');
  });

  it('validates subagent settings updates without modifying Pi settings', async () => {
    await mkdir(join(root, 'bin'), { recursive: true });
    await writeFile(
      join(root, 'bin', 'pi'),
      [
        '#!/bin/sh',
        'echo "provider    model                       context  max-out  thinking  images"',
        'echo "openrouter  anthropic/claude-sonnet-5  1M       128K     yes       yes"',
        'echo "openrouter  shared-model              1M       128K     yes       no"',
        'echo "anthropic   shared-model              1M       128K     yes       no"',
        '',
      ].join('\n'),
      { mode: 0o755 },
    );
    const settingsPath = join(root, 'settings.json');
    await writeFile(
      settingsPath,
      JSON.stringify({
        theme: 'dark',
        subagents: {
          defaultModel: 'anthropic/claude-sonnet-5',
          agentOverrides: {
            reviewer: { model: 'anthropic/claude-sonnet-5', disabled: false },
            scribe: 'inherit',
          },
        },
      }),
    );
    const rawBefore = await readFile(settingsPath, 'utf8');

    const cases: Array<[Record<string, unknown>, number, string]> = [
      [{ subagents: { defaultModel: '[redacted]' } }, 400, 'invalid_request'],
      [{ subagents: { defaultThinking: false } }, 400, 'invalid_request'],
      [{ subagents: { extra: {} } }, 400, 'invalid_request'],
      [
        { subagents: { overrides: [{ agent: '__proto__', thinking: 'low' }] } },
        400,
        'invalid_request',
      ],
      [
        {
          subagents: {
            overrides: [
              { agent: 'reviewer', thinking: 'low' },
              { agent: ' reviewer ', thinking: 'high' },
            ],
          },
        },
        400,
        'invalid_request',
      ],
      [
        { subagents: { overrides: [{ agent: 'reviewer', remove: true, thinking: 'low' }] } },
        400,
        'invalid_request',
      ],
      [{ subagents: { defaultProvider: 'unknown-provider' } }, 400, 'unknown_provider'],
      [{ subagents: { defaultModel: 'not-in-catalog' } }, 400, 'unknown_model'],
      [
        { subagents: { overrides: [{ agent: 'reviewer', model: 'shared-model' }] } },
        400,
        'ambiguous_model',
      ],
      [
        { subagents: { overrides: [{ agent: 'scribe', thinking: 'low' }] } },
        409,
        'subagent_settings_invalid',
      ],
    ];
    for (const [payload, status, code] of cases) {
      const response = await app.inject({ method: 'PUT', url: '/api/settings', payload });
      expect(response.statusCode, JSON.stringify(payload)).toBe(status);
      expect(response.json().error.code, JSON.stringify(payload)).toBe(code);
    }
    expect(await readFile(settingsPath, 'utf8')).toBe(rawBefore);

    await writeFile(settingsPath, JSON.stringify({ theme: 'dark', subagents: ['disabled'] }));
    const rawSubagentsBefore = await readFile(settingsPath, 'utf8');
    const invalidSubagents = await app.inject({
      method: 'PUT',
      url: '/api/settings',
      payload: { subagents: { defaultThinking: 'low' } },
    });
    expect(invalidSubagents.statusCode).toBe(409);
    expect(invalidSubagents.json().error.code).toBe('subagent_settings_invalid');
    expect(await readFile(settingsPath, 'utf8')).toBe(rawSubagentsBefore);
  });

  it('shows an explicit rename label and rejects unsafe or invalid names', async () => {
    process.env.FAKE_HERDR_LABELS = JSON.stringify({ 'hurrdurr.rename': 'Renamed elsewhere' });
    const bootstrap = await app.inject({ method: 'GET', url: '/api/bootstrap' });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json().liveSessions[0].name).toBe('Renamed elsewhere');

    process.env.FAKE_HERDR_STATUS = 'blocked';
    const blocked = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/name',
      payload: { name: 'Renamed while blocked', expectedPath: sessionPath },
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error.code).toBe('agent_not_ready');

    process.env.FAKE_HERDR_STATUS = 'idle';
    const empty = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/name',
      payload: { name: '   ', expectedPath: sessionPath },
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error.code).toBe('invalid_request');
  });

  it('stages prompt attachments outside the worktree and sends their paths to Pi', async () => {
    const argvLog = join(root, 'herdr-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;
    const contents = '# Attached notes\nRead this carefully.\n';

    const response = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/prompt',
      payload: {
        text: 'Summarize the attachment',
        attachments: [
          {
            name: '../notes.txt',
            mimeType: 'text/plain',
            data: Buffer.from(contents).toString('base64'),
          },
        ],
        expectedPath: sessionPath,
      },
    });

    expect(response.statusCode).toBe(200);
    const commands = (await readFile(argvLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    const send = commands.find((args) => args[0] === 'send')!;
    const sentText = send[2]!;
    expect(sentText).toContain('<attached_files>');
    expect(sentText).toContain('Summarize the attachment');
    const pathLine = sentText.split('\n').find((line) => line.startsWith('- '))!;
    const uploadedPath = pathLine.slice(2);
    expect(uploadedPath).toContain(join(root, 'state', 'attachments'));
    expect(uploadedPath).not.toContain(projectPath);
    expect(uploadedPath).toContain('01-notes.txt');
    await expect(readFile(uploadedPath, 'utf8')).resolves.toBe(contents);
  });

  it('accepts attachment-only prompts and validates empty or malformed requests', async () => {
    const attachment = {
      name: 'screenshot.png',
      mimeType: 'image/png',
      data: Buffer.from([137, 80, 78, 71]).toString('base64'),
    };
    const imageOnly = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/prompt',
      payload: { text: '   ', attachments: [attachment], expectedPath: sessionPath },
    });
    expect(imageOnly.statusCode).toBe(200);

    const empty = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/prompt',
      payload: { text: '   ', expectedPath: sessionPath },
    });
    expect(empty.statusCode).toBe(400);
    expect(empty.json().error.message).toContain('Enter a message or attach');

    const malformed = await app.inject({
      method: 'POST',
      url: '/api/sessions/live/w1%3Ap1/prompt',
      payload: {
        text: '',
        attachments: [{ ...attachment, data: 'not base64!' }],
        expectedPath: sessionPath,
      },
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json().error.code).toBe('invalid_request');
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

  it('lists Pi model suggestions and passes a selected model to new sessions', async () => {
    const unavailable = await app.inject({ method: 'GET', url: '/api/models' });
    expect(unavailable.statusCode).toBe(200);
    expect(unavailable.json()).toEqual({ models: [] });

    const binDir = join(root, 'bin');
    await mkdir(binDir, { recursive: true });
    await writeFile(
      join(binDir, 'pi'),
      '#!/bin/sh\nprintf "provider  model  context\\nopenrouter  anthropic/claude-sonnet-5  1M\\nopenrouter  z-ai/glm-latest  1M\\n"\n',
      { mode: 0o755 },
    );
    const catalog = await app.inject({ method: 'GET', url: '/api/models' });
    expect(catalog.statusCode).toBe(200);
    expect(catalog.json()).toEqual({
      models: [
        { provider: 'openrouter', id: 'anthropic/claude-sonnet-5' },
        { provider: 'openrouter', id: 'z-ai/glm-latest' },
      ],
    });

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { cwd: projectPath, model: '--include-tools' },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.code).toBe('invalid_request');

    const argvLog = join(root, 'herdr-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;
    const created = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { cwd: projectPath, model: 'openrouter/anthropic/claude-sonnet-5' },
    });
    expect(created.statusCode).toBe(201);
    const commands = (await readFile(argvLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    const run = commands.find((args) => args[0] === 'run')!;
    const modelIndex = run.indexOf('--model');
    expect(modelIndex).toBeGreaterThanOrEqual(0);
    expect(run[modelIndex + 1]).toBe('openrouter/anthropic/claude-sonnet-5');
  });

  it('creates a session and runs a validated initial command after startup', async () => {
    const argvLog = join(root, 'initial-command-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;

    const created = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: {
        cwd: projectPath,
        name: 'Initial command',
        initialCommand: { name: 'name', argument: 'Palette session' },
      },
    });

    expect(created.statusCode).toBe(201);
    expect(created.json()).toEqual({ ok: true, paneId: 'w1:p1' });
    const commands = (await readFile(argvLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    const runIndex = commands.findIndex((args) => args[0] === 'run');
    const sendIndex = commands.findIndex((args) => args[0] === 'send');
    expect(runIndex).toBeGreaterThanOrEqual(0);
    expect(sendIndex).toBeGreaterThan(runIndex);
    expect(commands[sendIndex]?.[2]).toBe('/name Palette session');
    expect(commands.find((args) => args[0] === 'label')).toEqual([
      'label',
      'w1:p1',
      'hurrdurr.name=Palette session',
      'hurrdurr.rename=Palette session',
      '--json',
    ]);
  });

  it('runs a prompt-template initial command through the prompt path', async () => {
    await mkdir(join(root, 'prompts'), { recursive: true });
    await writeFile(join(root, 'prompts', 'review.md'), 'Review this change.\n');
    const argvLog = join(root, 'initial-template-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;

    const created = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: {
        cwd: projectPath,
        initialCommand: { name: 'review', argument: 'the diff' },
      },
    });

    expect(created.statusCode).toBe(201);
    const commands = (await readFile(argvLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    expect(commands.find((args) => args[0] === 'send')?.[2]).toBe('/review the diff');
  });

  it('runs a confirmed compact initial command through background delivery', async () => {
    const argvLog = join(root, 'initial-compact-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;

    const created = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: {
        cwd: projectPath,
        initialCommand: { name: 'compact', argument: 'keep decisions', confirm: true },
      },
    });

    expect(created.statusCode).toBe(201);
    expect(created.json()).toEqual({ ok: true, paneId: 'w1:p1' });
    await expect
      .poll(
        async () => {
          const commands = (await readFile(argvLog, 'utf8'))
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as string[]);
          return commands.find((args) => args[0] === 'send')?.[2];
        },
        { timeout: 5_000 },
      )
      .toBe('/compact keep decisions');
  });

  it('creates a session with a plain initial prompt after the settled-state check', async () => {
    const argvLog = join(root, 'initial-prompt-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;

    const created = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { cwd: projectPath, initialPrompt: '  Start working  ' },
    });

    expect(created.statusCode).toBe(201);
    expect(created.json()).toEqual({ ok: true, paneId: 'w1:p1' });
    const commands = (await readFile(argvLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    expect(commands.find((args) => args[0] === 'send')?.[2]).toBe('Start working');
  });

  it('rejects command-shaped initial prompts without starting a terminal', async () => {
    const argvLog = join(root, 'initial-prompt-guard-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;

    for (const [text, code] of [
      ['/share', 'command_requires_command_route'],
      ['/model openai/gpt-test', 'command_requires_command_route'],
      ['!id', 'shell_command_not_allowed'],
      ['!!pwd', 'shell_command_not_allowed'],
    ] as const) {
      const rejected = await app.inject({
        method: 'POST',
        url: '/api/sessions',
        payload: { cwd: projectPath, initialPrompt: text },
      });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json().error.code).toBe(code);
    }
    await expect(stat(argvLog)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(join(root, 'state', 'worktrees'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('rejects invalid, unconfirmed, and unavailable initial commands before starting a terminal', async () => {
    const binDir = join(root, 'bin');
    await mkdir(binDir, { recursive: true });
    await writeFile(
      join(binDir, 'pi'),
      '#!/bin/sh\nprintf "provider  model  context\\nopenrouter  anthropic/claude-sonnet-5  1M\\n"\n',
      { mode: 0o755 },
    );
    const argvLog = join(root, 'initial-command-guard-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;

    const cases: Array<{ initialCommand: Record<string, unknown>; code: string }> = [
      { initialCommand: { name: 'compact' }, code: 'confirmation_required' },
      { initialCommand: { name: 'quit' }, code: 'command_unavailable' },
      { initialCommand: { name: 'mystery' }, code: 'unknown_command' },
      { initialCommand: { name: 'name', argument: '   ' }, code: 'argument_required' },
      { initialCommand: { name: 'name', argument: 'a'.repeat(101) }, code: 'invalid_session_name' },
      {
        initialCommand: { name: 'thinking', argument: 'enormous' },
        code: 'invalid_thinking_level',
      },
      { initialCommand: { name: 'model', argument: 'sonnet' }, code: 'unknown_model' },
      { initialCommand: { name: 'reload', argument: 'extra' }, code: 'argument_not_supported' },
      { initialCommand: { name: '/name' }, code: 'invalid_request' },
    ];
    for (const { initialCommand, code } of cases) {
      const rejected = await app.inject({
        method: 'POST',
        url: '/api/sessions',
        payload: { cwd: projectPath, initialCommand },
      });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json().error.code).toBe(code);
    }
    await expect(stat(argvLog)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(join(root, 'state', 'worktrees'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('rejects requests providing both initialPrompt and initialCommand', async () => {
    const argvLog = join(root, 'initial-both-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;

    const rejected = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: {
        cwd: projectPath,
        initialPrompt: 'hello',
        initialCommand: { name: 'name', argument: 'Both' },
      },
    });

    expect(rejected.statusCode).toBe(400);
    expect(rejected.json().error.code).toBe('invalid_request');
    await expect(stat(argvLog)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(join(root, 'state', 'worktrees'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('blocks an unsettled new terminal and rolls back its workspace', async () => {
    process.env.FAKE_HERDR_STATUS = 'blocked';
    const argvLog = join(root, 'blocked-initial-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;

    const rejected = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { cwd: projectPath, initialPrompt: 'hello' },
    });

    expect(rejected.statusCode).toBe(409);
    expect(rejected.json().error.code).toBe('agent_not_idle');
    const commands = (await readFile(argvLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    expect(commands.some((args) => args[0] === 'run')).toBe(true);
    expect(commands.some((args) => args[0] === 'send')).toBe(false);
    expect(commands.some((args) => args[0] === 'kill')).toBe(true);
    expect(await readdir(join(root, 'state', 'worktrees'))).toEqual([]);
    expect(await readdir(join(root, 'state', 'workspaces'))).toEqual([]);
  });

  it('logs background initial-command delivery failures without failing creation', async () => {
    process.env.FAKE_HERDR_SEND_ERROR = 'fake_send_failed';
    const argvLog = join(root, 'failed-delivery-argv.jsonl');
    process.env.FAKE_HERDR_ARGV_LOG = argvLog;
    const warn = vi.spyOn(app.log, 'warn');

    const created = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { cwd: projectPath, initialCommand: { name: 'thinking', argument: 'low' } },
    });

    expect(created.statusCode).toBe(201);
    expect(created.json()).toEqual({ ok: true, paneId: 'w1:p1' });
    await expect
      .poll(
        () => warn.mock.calls.some((call) => call[1] === 'Pi initial command delivery failed'),
        {
          timeout: 5_000,
        },
      )
      .toBe(true);
    const commands = (await readFile(argvLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    expect(commands.find((args) => args[0] === 'send')?.[2]).toBe('/thinking low');
    // A failed background command must not kill the pane or roll back the workspace
    // the client has already opened; it stays live for retry.
    expect(commands.some((args) => args[0] === 'kill')).toBe(false);
    expect(await readdir(join(root, 'state', 'worktrees'))).toHaveLength(1);
    expect(await readdir(join(root, 'state', 'workspaces'))).toHaveLength(1);
    warn.mockRestore();
  });

  it('tracks, archives, and permanently deletes a managed historical session', async () => {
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
    const commands = (await readFile(argvLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    const run = commands.find((args) => args[0] === 'run')!;
    const worktreeCwd = run[run.indexOf('--cwd') + 1]!;
    expect(worktreeCwd).not.toBe(projectPath);
    expect(worktreeCwd).toContain(join(root, 'state', 'worktrees'));

    await writeFile(join(worktreeCwd, 'session.ts'), 'export const session = true;\n');
    await writeFile(join(projectPath, 'outside.ts'), 'export const outside = true;\n');
    process.env.FAKE_PI_SESSION = sessionPath;
    process.env.FAKE_HERDR_CWD = worktreeCwd;
    const live = await app.inject({
      method: 'GET',
      url: `/api/sessions/live/w1%3Ap1/diff?expectedPath=${encodeURIComponent(sessionPath)}`,
    });
    expect(live.statusCode).toBe(200);
    expect(live.json().patch).toContain('session.ts');
    expect(live.json().patch).not.toContain('outside.ts');
    expect(live.json().workspace.archived).toBe(false);

    await execFileAsync('git', ['-C', worktreeCwd, 'add', '.']);
    await execFileAsync('git', ['-C', worktreeCwd, 'commit', '--quiet', '-m', 'session work']);
    const activeHistory = await app.inject({
      method: 'GET',
      url: `/api/sessions/history/diff?path=${encodeURIComponent(sessionPath)}`,
    });
    expect(activeHistory.statusCode).toBe(200);
    expect(activeHistory.json().patch).toContain('+export const session = true;');
    expect(activeHistory.json().patch).not.toContain('outside.ts');

    const unconfirmed = await app.inject({
      method: 'POST',
      url: '/api/sessions/history/workspace/archive',
      payload: { path: sessionPath },
    });
    expect(unconfirmed.statusCode).toBe(400);

    const activeArchive = await app.inject({
      method: 'POST',
      url: '/api/sessions/history/workspace/archive',
      payload: { path: sessionPath, confirm: true },
    });
    expect(activeArchive.statusCode).toBe(409);
    expect(activeArchive.json().error.code).toBe('workspace_active');

    const activeDelete = await app.inject({
      method: 'POST',
      url: '/api/sessions/history/delete',
      payload: { path: sessionPath, confirm: true },
    });
    expect(activeDelete.statusCode).toBe(409);
    expect(activeDelete.json().error.code).toBe('session_active');
    await expect(stat(sessionPath)).resolves.toBeDefined();

    process.env.FAKE_HERDR_NO_SESSIONS = '1';
    const bootstrap = await app.inject({ method: 'GET', url: '/api/bootstrap' });
    expect(bootstrap.json().historicalSessions[0].workspace).toEqual({ archived: false });

    // Build output is ignored, so it is discarded only after an explicit confirmation.
    await mkdir(join(worktreeCwd, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(join(worktreeCwd, 'node_modules', 'pkg', 'index.js'), 'module.exports = {};\n');
    const ignoredFiles = await app.inject({
      method: 'POST',
      url: '/api/sessions/history/workspace/archive',
      payload: { path: sessionPath, confirm: true },
    });
    expect(ignoredFiles.statusCode).toBe(409);
    expect(ignoredFiles.json().error.code).toBe('workspace_ignored_files');
    expect(ignoredFiles.json().error.message).toContain('node_modules');

    const archived = await app.inject({
      method: 'POST',
      url: '/api/sessions/history/workspace/archive',
      payload: { path: sessionPath, confirm: true, discardIgnored: true },
    });
    expect(archived.statusCode).toBe(200);
    expect(archived.json().workspace.archived).toBe(true);
    await expect(stat(worktreeCwd)).rejects.toMatchObject({ code: 'ENOENT' });
    const archivedHistory = await app.inject({
      method: 'GET',
      url: `/api/sessions/history/diff?path=${encodeURIComponent(sessionPath)}`,
    });
    expect(archivedHistory.statusCode).toBe(200);
    expect(archivedHistory.json().patch).toContain('session.ts');

    const unmergedDelete = await app.inject({
      method: 'POST',
      url: '/api/sessions/history/delete',
      payload: { path: sessionPath, confirm: true },
    });
    expect(unmergedDelete.statusCode).toBe(409);
    expect(unmergedDelete.json().error.code).toBe('unmerged_session_changes');
    // The refusal happens before anything is removed, so the conversation still exists.
    await expect(stat(sessionPath)).resolves.toBeDefined();

    const deleted = await app.inject({
      method: 'POST',
      url: '/api/sessions/history/delete',
      payload: { path: sessionPath, confirm: true, discard: true },
    });
    expect(deleted.statusCode).toBe(200);
    await expect(stat(sessionPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(worktreeCwd)).rejects.toMatchObject({ code: 'ENOENT' });

    const afterDelete = await app.inject({ method: 'GET', url: '/api/bootstrap' });
    expect(afterDelete.json().historicalSessions).toEqual([]);
    const missing = await app.inject({
      method: 'GET',
      url: `/api/sessions/history/diff?path=${encodeURIComponent(sessionPath)}`,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('session_not_found');
  });

  it('deletes a legacy conversation without a managed workspace', async () => {
    process.env.FAKE_HERDR_NO_SESSIONS = '1';
    const deleted = await app.inject({
      method: 'POST',
      url: '/api/sessions/history/delete',
      payload: { path: sessionPath, confirm: true },
    });
    expect(deleted.statusCode).toBe(200);
    await expect(stat(sessionPath)).rejects.toMatchObject({ code: 'ENOENT' });

    const bootstrap = await app.inject({ method: 'GET', url: '/api/bootstrap' });
    expect(bootstrap.json().historicalSessions).toEqual([]);
  });

  it('validates bulk history cleanup requests before deleting anything', async () => {
    process.env.FAKE_HERDR_NO_SESSIONS = '1';
    const overLimit = Array.from({ length: MAX_SESSION_CLEANUP + 1 }, (_, index) =>
      join(root, 'sessions', '--demo--', `s${index}.jsonl`),
    );
    const payloads = [
      { paths: [], confirm: true },
      { paths: [sessionPath] },
      { paths: [sessionPath], confirm: false },
      { paths: overLimit, confirm: true },
    ];

    for (const payload of payloads) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/sessions/history/cleanup',
        payload,
      });
      expect(response.statusCode).toBe(400);
    }
    await expect(stat(sessionPath)).resolves.toBeDefined();
  });

  it('rejects an invalid session path in a cleanup batch before removing any session', async () => {
    process.env.FAKE_HERDR_NO_SESSIONS = '1';
    const outside = join(root, 'outside.jsonl');
    await writeFile(outside, '');
    const notJsonl = join(root, 'sessions', '--demo--', 'notes.txt');
    await writeFile(notJsonl, 'notes');
    const escape = join(root, 'sessions', '--demo--', 'escape.jsonl');
    await symlink(outside, escape);

    for (const invalid of [outside, notJsonl, escape]) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/sessions/history/cleanup',
        payload: { paths: [sessionPath, invalid], confirm: true },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('invalid_session_path');
      await expect(stat(sessionPath)).resolves.toBeDefined();
    }
  });

  it('cleans up selected historical sessions and reports skipped ones', async () => {
    const legacyPath = join(root, 'sessions', '--demo--', 'legacy.jsonl');
    await writeFile(
      legacyPath,
      `${JSON.stringify({ type: 'session', version: 3, id: 'legacy', timestamp: '2026-01-01T00:00:00.000Z', cwd: projectPath })}\n${JSON.stringify({ type: 'message', id: 'legacy-a', parentId: null, timestamp: '2026-01-01T00:00:01.000Z', message: { role: 'user', content: 'Legacy fixture', timestamp: 1 } })}\n`,
    );
    const missing = join(root, 'sessions', '--demo--', 'missing.jsonl');

    const response = await app.inject({
      method: 'POST',
      url: '/api/sessions/history/cleanup',
      payload: { paths: [sessionPath, legacyPath, missing], confirm: true },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      deleted: [legacyPath],
      skipped: [
        {
          path: sessionPath,
          code: 'session_active',
          message: 'Close the live session before deleting it.',
        },
        { path: missing, code: 'session_not_found', message: 'Pi session file not found.' },
      ],
    });
    await expect(stat(sessionPath)).resolves.toBeDefined();
    await expect(stat(legacyPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('skips sessions with dirty or unmerged workspace commits until cleanup discards them', async () => {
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
    const commands = (await readFile(argvLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    const run = commands.find((args) => args[0] === 'run')!;
    const worktreeCwd = run[run.indexOf('--cwd') + 1]!;
    await writeFile(join(worktreeCwd, 'session.ts'), 'export const session = true;\n');
    process.env.FAKE_HERDR_NO_SESSIONS = '1';

    const dirty = await app.inject({
      method: 'POST',
      url: '/api/sessions/history/cleanup',
      payload: { paths: [sessionPath], confirm: true },
    });
    expect(dirty.statusCode).toBe(200);
    expect(dirty.json()).toEqual({
      deleted: [],
      skipped: [
        {
          path: sessionPath,
          code: 'workspace_dirty',
          message: 'Commit or remove all session changes before deleting this workspace.',
        },
      ],
    });
    await expect(stat(sessionPath)).resolves.toBeDefined();

    await execFileAsync('git', ['-C', worktreeCwd, 'add', '.']);
    await execFileAsync('git', ['-C', worktreeCwd, 'commit', '--quiet', '-m', 'session work']);
    const legacyPath = join(root, 'sessions', '--demo--', 'legacy.jsonl');
    await writeFile(
      legacyPath,
      `${JSON.stringify({ type: 'session', version: 3, id: 'legacy', timestamp: '2026-01-01T00:00:00.000Z', cwd: projectPath })}\n`,
    );

    const firstPass = await app.inject({
      method: 'POST',
      url: '/api/sessions/history/cleanup',
      payload: { paths: [sessionPath, legacyPath], confirm: true },
    });
    expect(firstPass.statusCode).toBe(200);
    expect(firstPass.json()).toEqual({
      deleted: [legacyPath],
      skipped: [
        {
          path: sessionPath,
          code: 'unmerged_session_changes',
          message:
            'This session has unmerged commits. Archive it or explicitly confirm discarding them.',
        },
      ],
    });
    await expect(stat(sessionPath)).resolves.toBeDefined();
    await expect(stat(worktreeCwd)).resolves.toBeDefined();

    const discarded = await app.inject({
      method: 'POST',
      url: '/api/sessions/history/cleanup',
      payload: { paths: [sessionPath, legacyPath], confirm: true, discard: true },
    });
    expect(discarded.statusCode).toBe(200);
    expect(discarded.json()).toEqual({
      deleted: [sessionPath],
      skipped: [
        { path: legacyPath, code: 'session_not_found', message: 'Pi session file not found.' },
      ],
    });
    await expect(stat(sessionPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(worktreeCwd)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('skips a session whose managed worktree directory is missing', async () => {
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
    const commands = (await readFile(argvLog, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[]);
    const run = commands.find((args) => args[0] === 'run')!;
    const worktreeCwd = run[run.indexOf('--cwd') + 1]!;
    await rm(worktreeCwd, { recursive: true, force: true });
    process.env.FAKE_HERDR_NO_SESSIONS = '1';

    const response = await app.inject({
      method: 'POST',
      url: '/api/sessions/history/cleanup',
      payload: { paths: [sessionPath], confirm: true },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      deleted: [],
      skipped: [
        {
          path: sessionPath,
          code: 'missing_cwd',
          message: 'This session working directory no longer exists.',
        },
      ],
    });
    await expect(stat(sessionPath)).resolves.toBeDefined();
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

describe('subagent async activity API', () => {
  it('reports asyncRuns only on the live session that owns an active run', async () => {
    const ownRun = '11111111-1111-4111-8111-111111111111';
    const otherRun = '22222222-2222-4222-8222-222222222222';
    await writeSubagentRun(ownRun, { state: 'running', sessionId: sessionPath });
    await writeSubagentRun(otherRun, {
      state: 'running',
      sessionId: join(root, 'sessions', '--demo--', 'other.jsonl'),
    });

    const withoutActiveRun = await app.inject({ method: 'GET', url: '/api/bootstrap' });
    expect(withoutActiveRun.statusCode).toBe(200);
    expect(withoutActiveRun.json().liveSessions[0]).not.toHaveProperty('asyncRuns');

    await markSubagentRunActive(otherRun);
    const otherActive = await app.inject({ method: 'GET', url: '/api/bootstrap' });
    expect(otherActive.json().liveSessions[0]).not.toHaveProperty('asyncRuns');

    await markSubagentRunActive(ownRun);
    const ownActive = await app.inject({ method: 'GET', url: '/api/bootstrap' });
    expect(ownActive.statusCode).toBe(200);
    expect(ownActive.json().liveSessions[0].asyncRuns).toEqual({ active: 1 });
  });

  it('counts only leaf live runs for a workflow parent and child, omitting asyncRuns when nothing is live', async () => {
    const parentRun = '44444444-4444-4444-8444-444444444444';
    const childRun = '55555555-5555-4555-8555-555555555555';
    await writeSubagentRun(parentRun, { state: 'running', sessionId: sessionPath });
    await writeSubagentRun(childRun, {
      state: 'running',
      sessionId: sessionPath,
      parentWorkflowRunId: parentRun,
    });
    await markSubagentRunActive(parentRun);
    await markSubagentRunActive(childRun);

    const withWorkflow = await app.inject({ method: 'GET', url: '/api/bootstrap' });
    expect(withWorkflow.statusCode).toBe(200);
    expect(withWorkflow.json().liveSessions[0].asyncRuns).toEqual({ active: 1 });

    await writeSubagentRun(parentRun, { state: 'complete', sessionId: sessionPath });
    await writeSubagentRun(childRun, { state: 'failed', sessionId: sessionPath });
    const afterTerminal = await app.inject({ method: 'GET', url: '/api/bootstrap' });
    expect(afterTerminal.statusCode).toBe(200);
    expect(afterTerminal.json().liveSessions[0]).not.toHaveProperty('asyncRuns');
  });

  it('reports authoritative run state for a live transcript launch without a completion notice', async () => {
    const runId = '33333333-3333-4333-8333-333333333333';
    await writeSubagentTranscript(runId);
    await writeSubagentRun(runId, {
      runId,
      sessionId: sessionPath,
      mode: 'workflow',
      state: 'running',
      currentStep: 1,
      steps: [
        {
          childId: 'step-1',
          agent: 'worker',
          label: 'Parse input',
          status: 'completed',
          durationMs: 120,
        },
        {
          childId: 'step-2',
          agent: 'reviewer',
          label: 'Review output',
          status: 'running',
          currentTool: 'read',
          progressText: 'Checking files',
        },
      ],
    });

    const detail = await app.inject({
      method: 'GET',
      url: `/api/sessions/live/w1%3Ap1?expectedPath=${encodeURIComponent(sessionPath)}`,
    });
    expect(detail.statusCode).toBe(200);
    const body = detail.json();
    expect(
      body.items.some(
        (item: { type?: string; name?: string }) =>
          item.type === 'tool' && item.name === 'subagent',
      ),
    ).toBe(true);
    expect(body.subagentActivity.runs).toHaveLength(1);
    expect(body.subagentActivity.runs[0]).toMatchObject({
      runId,
      mode: 'workflow',
      state: 'running',
      currentStep: 1,
      currentTool: 'read',
      observed: 'reported',
    });
    expect(body.subagentActivity.runs[0].steps).toEqual([
      expect.objectContaining({
        key: 'step-1',
        agent: 'worker',
        label: 'Parse input',
        state: 'completed',
      }),
      expect.objectContaining({
        key: 'step-2',
        agent: 'reviewer',
        label: 'Review output',
        state: 'running',
        currentTool: 'read',
        note: 'Checking files',
      }),
    ]);
  });

  it('folds a completed async run totalCost into session stats when never collected', async () => {
    const runId = '77777777-7777-4777-8777-777777777777';
    await writeCostTranscript(runId, false);
    await writeSubagentRun(runId, {
      runId,
      sessionId: sessionPath,
      mode: 'single',
      state: 'complete',
      totalCost: { inputTokens: 2_000, outputTokens: 300, costUsd: 0.05 },
      steps: [
        {
          childId: 'step-1',
          agent: 'worker',
          status: 'complete',
          tokens: { input: 2_000, output: 300, total: 2_300 },
          totalCost: { inputTokens: 2_000, outputTokens: 300, costUsd: 0.05 },
        },
      ],
    });

    const detail = await app.inject({
      method: 'GET',
      url: `/api/sessions/live/w1%3Ap1?expectedPath=${encodeURIComponent(sessionPath)}`,
    });
    expect(detail.statusCode).toBe(200);
    const usage = detail.json().stats.usage;
    expect(usage).toMatchObject({ input: 3_000, output: 400, totalTokens: 3_400 });
    expect(usage.cost).toBeCloseTo(0.15, 10);
  });

  it('does not double-count an async run already collected through bg_wait', async () => {
    const runId = '88888888-8888-4888-8888-888888888888';
    await writeCostTranscript(runId, true);
    await writeSubagentRun(runId, {
      runId,
      sessionId: sessionPath,
      mode: 'single',
      state: 'complete',
      totalCost: { inputTokens: 2_000, outputTokens: 300, costUsd: 0.05 },
      steps: [
        {
          childId: 'step-1',
          agent: 'worker',
          status: 'complete',
          totalCost: { inputTokens: 2_000, outputTokens: 300, costUsd: 0.05 },
        },
      ],
    });

    const detail = await app.inject({
      method: 'GET',
      url: `/api/sessions/live/w1%3Ap1?expectedPath=${encodeURIComponent(sessionPath)}`,
    });
    expect(detail.statusCode).toBe(200);
    const usage = detail.json().stats.usage;
    expect(usage).toMatchObject({ input: 3_000, output: 400, totalTokens: 3_400 });
    expect(usage.cost).toBeCloseTo(0.15, 10);
  });

  it('folds settled step costs of a still-running async run into session stats', async () => {
    const runId = '99999999-9999-4999-8999-999999999999';
    await writeCostTranscript(runId, false);
    await writeSubagentRun(runId, {
      runId,
      sessionId: sessionPath,
      mode: 'parallel',
      state: 'running',
      steps: [
        {
          childId: 'step-1',
          agent: 'worker',
          status: 'complete',
          totalCost: { inputTokens: 500, outputTokens: 50, costUsd: 0.01 },
        },
        { childId: 'step-2', agent: 'reviewer', status: 'running' },
      ],
    });

    const detail = await app.inject({
      method: 'GET',
      url: `/api/sessions/live/w1%3Ap1?expectedPath=${encodeURIComponent(sessionPath)}`,
    });
    expect(detail.statusCode).toBe(200);
    const usage = detail.json().stats.usage;
    expect(usage).toMatchObject({ input: 1_500, output: 150, totalTokens: 1_650 });
    expect(usage.cost).toBeCloseTo(0.11, 10);
  });

  it('reports unavailable unknown state for a history launch with no readable status.json', async () => {
    const runId = '44444444-4444-4444-8444-444444444444';
    await writeSubagentTranscript(runId);

    const detail = await app.inject({
      method: 'GET',
      url: `/api/sessions/history?path=${encodeURIComponent(sessionPath)}`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().subagentActivity.runs[0]).toMatchObject({
      runId,
      state: 'unknown',
      observed: 'unavailable',
      steps: [],
    });
  });

  it('attaches completed worker output artifact contents without exposing their path', async () => {
    const runId = '66666666-6666-4666-8666-666666666666';
    await writeSubagentTranscript(runId);
    await writeSubagentRun(runId, {
      runId,
      sessionId: sessionPath,
      mode: 'workflow',
      state: 'completed',
      steps: [
        {
          childId: 'step-1',
          runId,
          agent: 'worker',
          label: 'Implement',
          status: 'completed',
        },
      ],
    });
    const artifactsDir = join(dirname(sessionPath), 'subagent-artifacts');
    await mkdir(artifactsDir, { recursive: true });
    const artifactPath = join(artifactsDir, `${runId}_worker_output.md`);
    await writeFile(artifactPath, '# Worker report\n\nFinished the change.');

    const detail = await app.inject({
      method: 'GET',
      url: `/api/sessions/live/w1%3Ap1?expectedPath=${encodeURIComponent(sessionPath)}`,
    });
    expect(detail.statusCode).toBe(200);
    const body = detail.json();
    expect(body.subagentActivity.runs[0].steps[0].runId).toBe(runId);
    expect(body.subagentActivity.artifacts[runId]).toEqual({
      text: '# Worker report\n\nFinished the change.',
      truncated: false,
      bytes: 37,
    });
    expect(detail.body).not.toContain(artifactPath);
    expect(detail.body).not.toContain(artifactsDir);
  });

  it('never serializes run-state artifact paths in API responses', async () => {
    const runId = '55555555-5555-4555-8555-555555555555';
    const secretSession = '/home/person/secret-child.jsonl';
    await writeSubagentTranscript(runId);
    await writeSubagentRun(runId, {
      runId,
      sessionId: sessionPath,
      cwd: '/home/person/secret-project',
      sessionFile: secretSession,
      state: 'running',
      currentStep: 0,
      steps: [
        {
          childId: 'step-1',
          agent: 'worker',
          label: 'Inspect',
          status: 'running',
          sessionFile: secretSession,
          transcriptPath: '/home/person/secret-transcript.jsonl',
          asyncDir: '/home/person/secret-async-dir',
        },
      ],
    });
    await markSubagentRunActive(runId);
    const runRoot = subagentRunsRoot();

    for (const url of [
      '/api/bootstrap',
      `/api/sessions/live/w1%3Ap1?expectedPath=${encodeURIComponent(sessionPath)}`,
      `/api/sessions/history?path=${encodeURIComponent(sessionPath)}`,
    ]) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain('/home/person');
      expect(response.body).not.toContain(runRoot);
    }
  });

  it('attaches live scripted workflow child prompts without exposing session paths', async () => {
    const workflowRun = '77777777-7777-4777-8777-777777777777';
    const childRun = '88888888-8888-4888-8888-888888888888';
    const completedChild = '99999999-9999-4999-8999-999999999999';
    await writeSubagentTranscript(workflowRun);
    const childSession = join(dirname(sessionPath), 'fixture', childRun, 'run-0', 'session.jsonl');
    await mkdir(dirname(childSession), { recursive: true });
    await writeFile(
      childSession,
      `${[
        { type: 'session', version: 3, id: 'child-fixture' },
        {
          type: 'message',
          id: 'child-1',
          parentId: null,
          message: {
            role: 'user',
            content: [{ type: 'text', text: 'Implement the live prompt projection' }],
          },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join('\n')}\n`,
    );
    const artifactsDir = join(dirname(sessionPath), 'subagent-artifacts');
    await mkdir(artifactsDir, { recursive: true });
    await writeFile(join(artifactsDir, `${childRun}_worker_output.md`), '# Child report');
    await writeSubagentRun(workflowRun, {
      runId: workflowRun,
      sessionId: sessionPath,
      mode: 'workflow',
      state: 'running',
      currentStep: 1,
      steps: [
        {
          workflowKey: 'item-1.review',
          runId: completedChild,
          agent: 'reviewer',
          label: 'Review',
          status: 'completed',
        },
        {
          workflowKey: 'item-2.implement',
          runId: childRun,
          agent: 'worker',
          label: 'Implement',
          status: 'running',
          description: '[prompt redacted]',
          sessionFile: childSession,
        },
      ],
    });
    await writeSubagentRun(completedChild, {
      runId: completedChild,
      sessionId: sessionPath,
      mode: 'single',
      state: 'completed',
      steps: [
        {
          agent: 'reviewer',
          status: 'complete',
          structuredOutput: JSON.stringify({ verdict: 'ok', summary: 'Done.' }),
        },
      ],
    });
    await writeSubagentRun(childRun, {
      runId: childRun,
      sessionId: sessionPath,
      parentWorkflowRunId: workflowRun,
      mode: 'single',
      state: 'running',
      steps: [
        {
          agent: 'worker',
          status: 'running',
          description: '[prompt redacted]',
          sessionFile: childSession,
        },
      ],
    });

    const detail = await app.inject({
      method: 'GET',
      url: `/api/sessions/live/w1%3Ap1?expectedPath=${encodeURIComponent(sessionPath)}`,
    });
    expect(detail.statusCode).toBe(200);
    const body = detail.json();
    expect(body.subagentActivity.prompts).toEqual({
      [childRun]: 'Implement the live prompt projection',
    });
    expect(body.subagentActivity.artifacts[childRun]).toEqual({
      text: '# Child report',
      truncated: false,
      bytes: 14,
    });
    expect(JSON.parse(body.subagentActivity.structuredOutputs[completedChild])).toEqual({
      verdict: 'ok',
      summary: 'Done.',
    });
    expect(detail.body).not.toContain(childSession);
    expect(detail.body).not.toContain('run-0/session.jsonl');
  });

  it('degrades history reads to no prompts after the run-state root is cleaned up', async () => {
    const runId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    await writeSubagentTranscript(runId);
    await writeSubagentRun(runId, {
      runId,
      sessionId: sessionPath,
      mode: 'workflow',
      state: 'running',
      steps: [
        {
          workflowKey: 'item-1.implement',
          runId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          agent: 'worker',
          label: 'Implement',
          status: 'running',
          description: '[prompt redacted]',
        },
      ],
    });
    await rm(join(root, 'pi-subagents'), { recursive: true, force: true });

    const detail = await app.inject({
      method: 'GET',
      url: `/api/sessions/history?path=${encodeURIComponent(sessionPath)}`,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().subagentActivity.runs[0]).toMatchObject({
      runId,
      state: 'unknown',
      observed: 'unavailable',
      steps: [],
    });
    expect(detail.json().subagentActivity).not.toHaveProperty('prompts');
  });
});

describe('local file endpoint', () => {
  it('serves allowlisted files with a sandboxed policy', async () => {
    const file = join(projectPath, 'shot.png');
    await writeFile(file, Buffer.from([137, 80, 78, 71]));

    const response = await app.inject({
      method: 'GET',
      url: `/api/files?path=${encodeURIComponent(file)}`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['content-disposition']).toBe('inline');
    expect(response.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(response.headers['cache-control']).toBe('private, max-age=60');
    expect(response.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-length']).toBe('4');
    expect(response.rawPayload).toEqual(Buffer.from([137, 80, 78, 71]));

    // The application policy still applies everywhere else.
    const bootstrap = await app.inject({ method: 'GET', url: '/api/bootstrap' });
    expect(bootstrap.headers['content-security-policy']).toContain("default-src 'self'");
  });

  it('serves transcript images by digest so payloads stay small', async () => {
    const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
    // A user message carrying an inline image, as Pi stores screenshots and attachments.
    await writeFile(
      sessionPath,
      `${JSON.stringify({ type: 'session', version: 3, id: 'fixture', timestamp: '2026-01-01T00:00:00.000Z', cwd: projectPath })}\n${JSON.stringify(
        {
          type: 'message',
          id: 'shot',
          parentId: null,
          timestamp: '2026-01-01T00:00:01.000Z',
          message: {
            role: 'user',
            content: [{ type: 'image', mimeType: 'image/png', data: bytes.toString('base64') }],
            timestamp: 1,
          },
        },
      )}\n`,
    );

    const detail = await app.inject({
      method: 'GET',
      url: `/api/sessions/history?path=${encodeURIComponent(sessionPath)}`,
    });
    expect(detail.statusCode).toBe(200);
    const imageId = detail.json().items[0].content[0].imageId as string;
    expect(imageId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The base64 bytes must not travel with the transcript itself.
    expect(detail.body).not.toContain(bytes.toString('base64'));

    const image = await app.inject({ method: 'GET', url: `/api/images/${imageId}` });
    expect(image.statusCode).toBe(200);
    expect(image.headers['content-type']).toBe('image/png');
    expect(image.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(image.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(image.rawPayload).toEqual(bytes);

    const missing = await app.inject({ method: 'GET', url: `/api/images/${'a'.repeat(43)}` });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: { code: 'image_not_found' } });

    const malformed = await app.inject({ method: 'GET', url: '/api/images/not-a-digest' });
    expect(malformed.statusCode).toBe(400);
    // Path traversal never reaches the route; either way it is not served.
    const traversal = await app.inject({ method: 'GET', url: '/api/images/../../etc/passwd' });
    expect(traversal.statusCode).toBeGreaterThanOrEqual(400);
  });

  it('compresses large JSON responses when the client accepts it', async () => {
    const long = 'A transcript message that is long enough to be worth compressing. '.repeat(80);
    await writeFile(
      sessionPath,
      `${JSON.stringify({ type: 'session', version: 3, id: 'fixture', timestamp: '2026-01-01T00:00:00.000Z', cwd: projectPath })}\n${JSON.stringify(
        {
          type: 'message',
          id: 'long',
          parentId: null,
          timestamp: '2026-01-01T00:00:01.000Z',
          message: { role: 'user', content: long, timestamp: 1 },
        },
      )}\n`,
    );
    const url = `/api/sessions/history?path=${encodeURIComponent(sessionPath)}`;

    const compressed = await app.inject({
      method: 'GET',
      url,
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(compressed.statusCode).toBe(200);
    expect(compressed.headers['content-encoding']).toBe('gzip');

    const plain = await app.inject({ method: 'GET', url });
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.body.length).toBeGreaterThan(4096);
  });

  it('resolves relative paths against the session working directory', async () => {
    await mkdir(join(projectPath, 'docs'), { recursive: true });
    await writeFile(join(projectPath, 'docs', 'notes.md'), '# Notes\n');

    const response = await app.inject({
      method: 'GET',
      url: `/api/files?path=docs/notes.md&cwd=${encodeURIComponent(projectPath)}`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(response.body).toBe('# Notes\n');

    const head = await app.inject({
      method: 'HEAD',
      url: `/api/files?path=docs/notes.md&cwd=${encodeURIComponent(projectPath)}`,
    });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe('');
    expect(head.headers['content-length']).toBe('8');
  });

  it('rejects paths outside the roots and malformed queries', async () => {
    const outside = join(root, 'secret.txt');
    await writeFile(outside, 'secret');

    const forbidden = await app.inject({
      method: 'GET',
      url: `/api/files?path=${encodeURIComponent(outside)}`,
    });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json().error.code).toBe('path_outside_roots');

    const encodedTraversal = encodeURIComponent(
      join(projectPath, '..', '..', 'secret.txt'),
    ).replaceAll('..', '%2e%2e');
    const traversal = await app.inject({
      method: 'GET',
      url: `/api/files?path=${encodedTraversal}`,
    });
    expect(traversal.statusCode).toBe(403);
    expect(traversal.json().error.code).toBe('path_outside_roots');

    const duplicate = await app.inject({ method: 'GET', url: '/api/files?path=a&path=b' });
    expect(duplicate.statusCode).toBe(400);
    expect(duplicate.json().error.code).toBe('invalid_request');

    const missing = await app.inject({
      method: 'GET',
      url: `/api/files?path=${encodeURIComponent(join(projectPath, 'missing.png'))}`,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('file_not_found');
  });
});

describe('push subscription API', () => {
  const endpoint = 'https://push.example/subscription-abc';
  const keys = {
    p256dh: 'BOrT-3x9vH1oI7-vYzQ0dK3sJ8n2hQq1wR5tU6yZ7aB8cD9eF0gH1iJ2kL3',
    auth: 'kM4nO5pQ6rS7',
  };
  const subscribe = () =>
    app.inject({ method: 'POST', url: '/api/push/subscriptions', payload: { endpoint, keys } });

  it('publishes the VAPID public key without the private one', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/push/key' });

    expect(response.statusCode).toBe(200);
    expect(response.json().publicKey).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(response.body).not.toContain('privateKey');
  });

  it('stores a device and forgets it again', async () => {
    const created = await subscribe();
    expect(created.statusCode).toBe(200);
    expect(created.json().id).toBeTruthy();

    const removed = await app.inject({
      method: 'DELETE',
      url: '/api/push/subscriptions',
      payload: { endpoint },
    });
    expect(removed.statusCode).toBe(200);
    expect(removed.json()).toEqual({ removed: true });
  });

  it('rejects a subscription that could never deliver', async () => {
    const insecure = await app.inject({
      method: 'POST',
      url: '/api/push/subscriptions',
      payload: { endpoint: 'http://push.example/abc', keys },
    });
    expect(insecure.statusCode).toBe(400);
    expect(insecure.json().error.code).toBe('invalid_request');

    const incomplete = await app.inject({
      method: 'POST',
      url: '/api/push/subscriptions',
      payload: { endpoint },
    });
    expect(incomplete.statusCode).toBe(400);
  });

  it('refuses a test notification when no device is subscribed', async () => {
    const response = await app.inject({ method: 'POST', url: '/api/push/test' });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('no_push_subscriptions');
    expect(pushSender).not.toHaveBeenCalled();
  });

  it('sends a test notification with high urgency to the registered device', async () => {
    await subscribe();

    const response = await app.inject({ method: 'POST', url: '/api/push/test' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ delivered: 1, pruned: 0, failed: 0 });
    const [target, payload, options] = pushSender.mock.calls[0] ?? [];
    expect(target).toMatchObject({ endpoint, keys });
    expect(JSON.parse(payload as string)).toMatchObject({
      type: 'session-status',
      title: 'Hurrdurr',
      tag: 'hurrdurr-test',
    });
    expect(options).toMatchObject({ urgency: 'high' });
  });

  it('records device-side push milestones for troubleshooting', async () => {
    const reported = await app.inject({
      method: 'POST',
      url: '/api/push/events',
      payload: { kind: 'received', at: '2026-01-01T00:00:00.000Z' },
    });
    expect(reported.statusCode).toBe(200);

    const listed = await app.inject({ method: 'GET', url: '/api/push/events' });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().events[0]).toMatchObject({ kind: 'received' });

    const invalid = await app.inject({
      method: 'POST',
      url: '/api/push/events',
      payload: { kind: 'leaked-endpoint' },
    });
    expect(invalid.statusCode).toBe(400);
  });
});
