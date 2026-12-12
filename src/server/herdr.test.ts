import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HerdrClient, HerdrCommandError } from './herdr';

/**
 * These tests cover the failure side of `HerdrClient.run`. The shared API fixture
 * (`test/fixtures/fake-herdr.mjs`) only ever prints one clean JSON line and exits 0,
 * so every error branch below is unreachable from the integration tests.
 */
let binDir = '';
const tempProcRoots: string[] = [];

async function fakeBinary(name: string, source: string): Promise<string> {
  const path = join(binDir, name);
  await writeFile(path, `#!/usr/bin/env node\n${source}\n`, 'utf8');
  await chmod(path, 0o755);
  return path;
}

beforeAll(async () => {
  binDir = await mkdtemp(join(tmpdir(), 'hurrdurr-herdr-test-'));
});

afterAll(async () => {
  await rm(binDir, { recursive: true, force: true });
  await Promise.all(tempProcRoots.map((path) => rm(path, { recursive: true, force: true })));
});

describe('HerdrClient.run', () => {
  it('rejects with invalid_response instead of fabricating an empty object', async () => {
    const binary = await fakeBinary('silent', 'process.exit(0);');
    const client = new HerdrClient(binary);

    const failure = client.run<{ terminals: unknown[] }>(['ls', '--json']);

    await expect(failure).rejects.toBeInstanceOf(HerdrCommandError);
    await expect(failure).rejects.toMatchObject({ code: 'invalid_response' });
    await expect(failure).rejects.toThrow(/returned no JSON output for `ls`/);
  });

  it('does not resolve an agent from a Core response that carried no JSON', async () => {
    const binary = await fakeBinary('noisy', "console.log('warning: no payload');");
    const client = new HerdrClient(binary);

    // Before this guard, `agent()` received `{}` and silently built an agent whose
    // identity fields were all undefined, so the pane was dropped downstream instead
    // of surfacing a Core protocol error.
    await expect(client.agent('t1')).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('parses the last JSON line when Core prints noise first', async () => {
    const binary = await fakeBinary(
      'noise-then-json',
      "console.log('starting core');\nconsole.log(JSON.stringify({ terminals: [{ address: 't1' }] }));",
    );
    const client = new HerdrClient(binary);

    await expect(client.run<{ terminals: unknown[] }>(['ls', '--json'])).resolves.toEqual({
      terminals: [{ address: 't1' }],
    });
  });

  it('surfaces the last stderr line when Core exits non-zero', async () => {
    const binary = await fakeBinary(
      'failing',
      "console.error('noise');\nconsole.error('pane t1 disappeared');\nprocess.exit(3);",
    );
    const client = new HerdrClient(binary);

    await expect(client.run(['get', 't1', '--json'])).rejects.toMatchObject({
      code: 'herdr_command_failed',
      message: 'pane t1 disappeared',
    });
  });

  it('rejects with the timeout code when Core does not answer in time', async () => {
    const binary = await fakeBinary('slow', 'setTimeout(() => process.exit(0), 5000);');
    const client = new HerdrClient(binary);

    await expect(client.run(['ls', '--json'], { timeoutMs: 50 })).rejects.toMatchObject({
      code: 'timeout',
    });
  });

  it('rejects with herdr_unavailable when the binary cannot be started', async () => {
    const client = new HerdrClient(join(binDir, 'does-not-exist'));

    await expect(client.run(['ls', '--json'])).rejects.toMatchObject({
      code: 'herdr_unavailable',
    });
  });
});

/**
 * Pi identity discovery for unlabeled panes. `run()` is real here; only the `/proc`
 * root is replaced with a directory tree, so the recovery path AGENTS.md relies on
 * ("never guess a live session's JSONL path") executes end to end.
 */
describe('HerdrClient.rename', () => {
  it('persists the display name and an explicit rename override as Core labels', async () => {
    const log = join(binDir, 'rename-args.json');
    const binary = await fakeBinary(
      'rename',
      `require('node:fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));\nprocess.stdout.write(JSON.stringify({ labels: {} }) + '\\n');`,
    );
    const client = new HerdrClient(binary);

    await client.rename('t1', 'New name');

    const args = JSON.parse(await readFile(log, 'utf8')) as string[];
    expect(args).toEqual([
      'label',
      't1',
      'hurrdurr.name=New name',
      'hurrdurr.rename=New name',
      '--json',
    ]);
  });
});

describe('HerdrClient environment', () => {
  it('drops the calling terminal identity so sends paste raw text', async () => {
    const log = join(binDir, 'terminal-env.json');
    const binary = await fakeBinary(
      'environment',
      `require('node:fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify({ terminal: process.env.HC_TERMINAL_ID ?? null, scope: process.env.HC_SCOPE ?? null }));\nprocess.stdout.write(JSON.stringify({ ok: true }) + '\\n');`,
    );
    const previous = { ...process.env };
    process.env.HC_TERMINAL_ID = 't99';
    process.env.HC_SCOPE = 'scope-1';
    try {
      await new HerdrClient(binary).run(['send', 't1', '/model', '--json']);
    } finally {
      process.env = previous;
    }

    // A Herdr-aware Core wraps the text as `<hc from=…>` when it recognizes the caller,
    // which would turn Pi's slash commands into ordinary chat messages.
    expect(JSON.parse(await readFile(log, 'utf8'))).toEqual({ terminal: null, scope: null });
  });
});

describe('HerdrClient /proc identity discovery', () => {
  const FOREGROUND_PID = 4242;

  async function terminalBinary(pid: number): Promise<string> {
    return fakeBinary(
      `terminal-${pid}`,
      `process.stdout.write(${JSON.stringify(
        JSON.stringify({
          address: 't1',
          state: 'live',
          cwd: '/tmp/project',
          labels: {},
          status: { state: 'idle' },
          foreground: { name: 'pi', cwd: '/tmp/project', pid },
        }),
      )} + '\\n');`,
    );
  }

  async function procFixture(
    root: string,
    processes: Record<number, { env: Record<string, string>; children?: number[] }>,
  ): Promise<void> {
    for (const [pid, spec] of Object.entries(processes)) {
      await mkdir(join(root, pid, 'task', pid), { recursive: true });
      const environ = Object.entries(spec.env)
        .map(([key, value]) => `${key}=${value}`)
        .join('\0');
      await writeFile(join(root, pid, 'environ'), environ);
      await writeFile(join(root, pid, 'task', pid, 'children'), (spec.children ?? []).join(' '));
    }
  }

  it('maps a pane from the foreground process environment', async () => {
    const binary = await terminalBinary(FOREGROUND_PID);
    const procRoot = await mkdtemp(join(tmpdir(), 'hurrdurr-proc-'));
    await procFixture(procRoot, {
      [FOREGROUND_PID]: { env: { PI_SESSION_FILE: '/sessions/from-proc.jsonl' } },
    });
    tempProcRoots.push(procRoot);

    const client = new HerdrClient(binary, undefined, 'pi', procRoot);
    const discovered = await client.agent('t1');

    expect(discovered.agent_session).toEqual({
      agent: 'pi',
      source: 'herdr-core:pi',
      kind: 'path',
      value: '/sessions/from-proc.jsonl',
    });
  });

  it('resolves an intercom session id discovered in a child process', async () => {
    const binary = await terminalBinary(FOREGROUND_PID);
    const procRoot = await mkdtemp(join(tmpdir(), 'hurrdurr-proc-'));
    await procFixture(procRoot, {
      [FOREGROUND_PID]: { env: {}, children: [4243] },
      4243: { env: { PI_INTERCOM_SESSION_ID: 'intercom-1' } },
    });
    tempProcRoots.push(procRoot);

    const resolveSessionId = async (id: string) =>
      id === 'intercom-1' ? '/sessions/by-id.jsonl' : undefined;
    const client = new HerdrClient(binary, resolveSessionId, 'pi', procRoot);
    const discovered = await client.agent('t1');

    expect(discovered.agent_session).toMatchObject({
      kind: 'path',
      value: '/sessions/by-id.jsonl',
    });
  });

  it('leaves a pane unmapped when the process tree reports several sessions', async () => {
    const binary = await terminalBinary(FOREGROUND_PID);
    const procRoot = await mkdtemp(join(tmpdir(), 'hurrdurr-proc-'));
    await procFixture(procRoot, {
      [FOREGROUND_PID]: { env: { PI_SESSION_FILE: '/sessions/one.jsonl' }, children: [4243] },
      4243: { env: { PI_SESSION_FILE: '/sessions/two.jsonl' } },
    });
    tempProcRoots.push(procRoot);

    const client = new HerdrClient(binary, undefined, 'pi', procRoot);
    const discovered = await client.agent('t1');

    // Ambiguous identity is deliberately not guessed.
    expect(discovered.agent_session).toBeUndefined();
  });

  it('leaves a pane unmapped when the process is gone', async () => {
    const binary = await terminalBinary(FOREGROUND_PID);
    const procRoot = await mkdtemp(join(tmpdir(), 'hurrdurr-proc-'));
    tempProcRoots.push(procRoot);

    const client = new HerdrClient(binary, undefined, 'pi', procRoot);

    await expect(client.agent('t1')).resolves.toMatchObject({ agent_session: undefined });
  });
});
