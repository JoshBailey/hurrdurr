import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type {
  MessageItem,
  SubagentActivity,
  SubagentRunActivity,
  SubagentStepActivity,
  ToolItem,
  TranscriptItem,
} from '../shared/types';
import {
  SubagentRunStore,
  transcriptArtifactRunIds,
  transcriptCountedRunIds,
  transcriptRunIds,
  uncountedAsyncCost,
  type SubagentRunCost,
} from './subagent-run-state';

const temporaryDirectories: string[] = [];

async function makeTempDir(prefix = 'hurrdurr-subagent-runs-'): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

async function writeStatus(root: string, runId: string, status: unknown): Promise<void> {
  const directory = join(root, runId);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'status.json'), JSON.stringify(status));
}

async function markActive(root: string, runId: string): Promise<void> {
  await mkdir(join(root, '.active-runs'), { recursive: true });
  await writeFile(join(root, '.active-runs', runId), '');
}

function firstRun(activity: SubagentActivity): SubagentRunActivity {
  const run = activity.runs[0];
  if (!run) throw new Error('expected a run');
  return run;
}

function stepAt(run: SubagentRunActivity, index: number): SubagentStepActivity {
  const step = run.steps[index];
  if (!step) throw new Error(`expected step ${index}`);
  return step;
}

function nodeCount(steps: readonly SubagentStepActivity[]): number {
  return steps.reduce((total, step) => total + 1 + (step.children?.length ?? 0), 0);
}

function childSessionPath(sessionPath: string, childRunId: string): string {
  const owned = sessionPath.slice(0, -'.jsonl'.length);
  return join(owned, childRunId, 'run-0', 'session.jsonl');
}

function userMessageEntry(content: unknown): Record<string, unknown> {
  return { type: 'message', id: 'child-1', parentId: null, message: { role: 'user', content } };
}

async function writeChildSession(
  sessionPath: string,
  childRunId: string,
  userContent: unknown,
): Promise<string> {
  const file = childSessionPath(sessionPath, childRunId);
  await mkdir(dirname(file), { recursive: true });
  const entries = [
    { type: 'session', version: 3, id: 'child-fixture' },
    {
      type: 'message',
      id: 'child-0',
      parentId: null,
      message: { role: 'system', content: 'preamble' },
    },
    userMessageEntry(userContent),
    userMessageEntry([{ type: 'text', text: 'later message' }]),
  ];
  await writeFile(file, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
  return file;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe('SubagentRunStore projection', () => {
  it('projects a running workflow run with per-step activity and no filesystem paths', async () => {
    const root = await makeTempDir();
    const runId = '12345678-1234-4234-9234-1234567890ab';
    await writeStatus(root, runId, {
      runId,
      sessionId: '/home/person/.pi/agent/sessions/parent.jsonl',
      cwd: '/home/person/secret-project',
      mode: 'workflow',
      state: 'running',
      startedAt: 1_000,
      lastUpdate: 2_000,
      lastActivityAt: 1_900,
      totalTokens: { input: 100, output: 50, total: 150 },
      turnCount: 9,
      currentStep: 2,
      steps: [
        {
          childId: 'item-1',
          agent: 'worker',
          label: 'Build the parser',
          status: 'completed',
          startedAt: 900,
          endedAt: 1_200,
          durationMs: 300,
          turnCount: 2,
          tokens: { input: 10, output: 5, total: 15 },
          sessionFile: '/home/person/.pi/agent/sessions/child-1.jsonl',
        },
        {
          childId: 'item-2',
          agent: 'reviewer',
          label: 'Review the parser',
          status: 'completed',
          durationMs: 200,
          turnCount: 3,
          tokens: { input: 20, output: 10, total: 30 },
          transcriptPath: '/home/person/.pi/agent/sessions/child-2.jsonl',
        },
        {
          childId: 'item-3',
          agent: 'worker',
          label: 'Run the integration tests',
          status: 'running',
          startedAt: 1_300,
          durationMs: 700,
          turnCount: 4,
          tokens: { input: 40, output: 10, total: 50 },
          currentTool: 'bash',
          progressText: 'Running the integration suite',
          sessionFile: '/home/person/.pi/agent/sessions/child-3.jsonl',
        },
      ],
    });
    await markActive(root, runId);
    const store = new SubagentRunStore(root);

    expect(await store.activeRunIds()).toEqual([runId]);
    const run = firstRun(await store.activity([runId]));

    expect(run).toMatchObject({
      runId,
      mode: 'workflow',
      state: 'running',
      observed: 'reported',
      startedAt: 1_000,
      lastUpdate: 2_000,
      lastActivityAt: 1_900,
      turnCount: 9,
      tokens: 150,
      currentStep: 2,
    });
    expect(run.steps).toHaveLength(3);
    expect(stepAt(run, 0)).toMatchObject({
      key: 'item-1',
      label: 'Build the parser',
      agent: 'worker',
      state: 'completed',
      startedAt: 900,
      endedAt: 1_200,
      durationMs: 300,
      turnCount: 2,
      tokens: 15,
    });
    expect(stepAt(run, 1)).toMatchObject({
      key: 'item-2',
      label: 'Review the parser',
      agent: 'reviewer',
      state: 'completed',
      durationMs: 200,
      turnCount: 3,
      tokens: 30,
    });
    expect(stepAt(run, 2)).toMatchObject({
      key: 'item-3',
      label: 'Run the integration tests',
      agent: 'worker',
      state: 'running',
      currentTool: 'bash',
      durationMs: 700,
      turnCount: 4,
      tokens: 50,
      note: 'Running the integration suite',
    });
    expect(run.currentTool).toBe('bash');
    expect(JSON.stringify(await store.activity([runId]))).not.toContain('/home/person');
    expect(JSON.stringify(await store.activity([runId]))).not.toContain(root);
  });

  it('flattens nested children one level under their step without paths or grandchildren', async () => {
    const root = await makeTempDir();
    const runId = 'run-nested';
    await writeStatus(root, runId, {
      runId,
      state: 'running',
      steps: [
        {
          childId: 'parent-child',
          agent: 'worker',
          label: 'Parent task',
          status: 'running',
          children: [
            {
              id: 'nested-1',
              agent: 'scout',
              sessionName: 'scout: inspect files',
              state: 'complete',
              currentTool: 'read',
              startedAt: 100,
              endedAt: 250,
              turnCount: 2,
              totalTokens: { input: 5, output: 3, total: 8 },
              sessionFile: '/home/person/nested.jsonl',
              asyncDir: '/tmp/pi-subagents/async-subagent-runs/nested-1',
              children: [{ id: 'too-deep', state: 'running' }],
            },
          ],
        },
      ],
    });
    const store = new SubagentRunStore(root);

    const run = firstRun(await store.activity([runId]));
    const parent = stepAt(run, 0);
    expect(parent.children).toHaveLength(1);
    const child = parent.children?.[0];
    expect(child).toMatchObject({
      key: 'nested-1',
      label: 'scout: inspect files',
      agent: 'scout',
      state: 'completed',
      currentTool: 'read',
      startedAt: 100,
      endedAt: 250,
      durationMs: 150,
      turnCount: 2,
      tokens: 8,
    });
    expect(child?.children).toBeUndefined();
    expect(JSON.stringify(run)).not.toContain('/home/person');
    expect(JSON.stringify(run)).not.toContain('.jsonl');
  });
});

describe('SubagentRunStore state mapping', () => {
  it.each([
    ['queued', 'queued'],
    ['pending', 'queued'],
    ['running', 'running'],
    ['complete', 'completed'],
    ['completed', 'completed'],
    ['partial', 'partial'],
    ['failed', 'failed'],
    ['rejected', 'failed'],
    ['paused', 'paused'],
    ['stopped', 'stopped'],
  ])('maps %s to %s', async (rawState, expected) => {
    const root = await makeTempDir();
    const runId = `run-${rawState}`;
    await writeStatus(root, runId, {
      runId,
      state: rawState,
      steps: [{ label: 'Work', status: rawState }],
    });
    const run = firstRun(await new SubagentRunStore(root).activity([runId]));
    expect(run.state).toBe(expected);
    expect(run.observed).toBe('reported');
    expect(stepAt(run, 0).state).toBe(expected);
  });

  it('ignores unknown state values without failing the artifact', async () => {
    const root = await makeTempDir();
    await writeStatus(root, 'run-future', {
      state: 'something-new',
      steps: [{ status: 'also-new' }],
      futureField: { nested: true },
    });

    const run = firstRun(await new SubagentRunStore(root).activity(['run-future']));
    expect(run.state).toBe('unknown');
    expect(run.observed).toBe('reported');
    expect(stepAt(run, 0).state).toBe('unknown');
  });

  it('upgrades needs_attention runs and bounds the note to 200 characters', async () => {
    const root = await makeTempDir();
    const longReason = `Watchdog: ${'waiting on a dependency '.repeat(20)}`;
    await writeStatus(root, 'run-attention', {
      state: 'running',
      activityState: 'needs_attention',
      steps: [
        {
          label: 'Investigate',
          status: 'running',
          watchdog: { phase: 'stale', reason: longReason },
        },
      ],
    });

    const run = firstRun(await new SubagentRunStore(root).activity(['run-attention']));
    expect(run.state).toBe('attention');
    expect(stepAt(run, 0).state).toBe('attention');
    expect(run.note).toBeDefined();
    expect(run.note?.length).toBeLessThanOrEqual(200);
    expect(stepAt(run, 0).note?.length).toBeLessThanOrEqual(200);
    expect(longReason.length).toBeGreaterThan(200);
  });

  it('upgrades a stale watchdog step even without a run activityState', async () => {
    const root = await makeTempDir();
    await writeStatus(root, 'run-stale', {
      state: 'running',
      steps: [
        {
          label: 'Blocked',
          status: 'running',
          watchdog: { phase: 'stale', reason: 'No child progress for 15m' },
        },
      ],
    });

    const run = firstRun(await new SubagentRunStore(root).activity(['run-stale']));
    expect(run.state).toBe('attention');
    expect(run.note).toBe('No child progress for 15m');
    expect(stepAt(run, 0).state).toBe('attention');
    expect(stepAt(run, 0).note).toBe('No child progress for 15m');
  });

  it('falls back to error or progressText for attention notes', async () => {
    const root = await makeTempDir();
    await writeStatus(root, 'run-error', {
      state: 'failed',
      activityState: 'needs_attention',
      error: 'Child crashed',
    });
    const run = firstRun(await new SubagentRunStore(root).activity(['run-error']));
    expect(run.state).toBe('attention');
    expect(run.note).toBe('Child crashed');
  });
});

describe('SubagentRunStore path safety', () => {
  it('omits escaping, absolute, malformed, and tool-calls ids without reading files', async () => {
    const parent = await makeTempDir('hurrdurr-runs-parent-');
    const root = join(parent, 'runs');
    const outside = join(parent, 'outside');
    await mkdir(root, { recursive: true });
    await mkdir(join(outside, 'escape'), { recursive: true });
    await writeFile(
      join(outside, 'escape', 'status.json'),
      JSON.stringify({ state: 'running', steps: [{ label: 'secret' }] }),
    );
    await writeFile(
      join(outside, 'absolute-run.json'),
      JSON.stringify({ state: 'running', steps: [{ label: 'secret' }] }),
    );
    const store = new SubagentRunStore(root);

    const rejectedIds = [
      '../escape',
      join(outside, 'absolute-run'),
      '/etc/passwd',
      '.hidden',
      'bad id',
      'a'.repeat(200),
      'tool-calls',
    ];
    for (const runId of rejectedIds) {
      expect((await store.activity([runId])).runs).toEqual([]);
    }

    const activity = await store.activity([...rejectedIds, 'missing-valid']);
    expect(activity.runs.map((run) => run.runId)).toEqual(['missing-valid']);
    expect(firstRun(activity)).toMatchObject({
      state: 'unknown',
      observed: 'unavailable',
      steps: [],
    });
    expect(JSON.stringify(activity)).not.toContain('/');
  });

  it('rejects a symlinked run directory pointing outside the root', async () => {
    const root = await makeTempDir();
    const outside = await makeTempDir('hurrdurr-runs-outside-');
    await writeStatus(outside, 'linked', {
      state: 'running',
      steps: [{ label: 'Escaped', status: 'running' }],
    });
    await symlink(join(outside, 'linked'), join(root, 'linked'));

    const run = firstRun(await new SubagentRunStore(root).activity(['linked']));
    expect(run).toEqual({ runId: 'linked', state: 'unknown', steps: [], observed: 'unavailable' });
  });

  it('lists only regular active-run marker files and skips tool-calls and symlinks', async () => {
    const root = await makeTempDir();
    const active = join(root, '.active-runs');
    await mkdir(join(active, 'tool-calls'), { recursive: true });
    await writeFile(join(active, 'run-a'), '');
    await writeFile(join(active, 'run-b'), '');
    await writeFile(join(active, 'bad name'), '');
    const target = join(root, 'marker-target');
    await writeFile(target, '');
    await symlink(target, join(active, 'linked-marker'));

    expect(await new SubagentRunStore(root).activeRunIds()).toEqual(['run-a', 'run-b']);
  });
});

describe('SubagentRunStore unavailable artifacts', () => {
  it('returns unavailable when the root or status file is missing', async () => {
    const missingRoot = join(await makeTempDir(), 'does-not-exist');
    const missingStore = new SubagentRunStore(missingRoot);
    expect(await missingStore.activeRunIds()).toEqual([]);
    expect(await missingStore.activeCounts()).toEqual(new Map());
    expect(firstRun(await missingStore.activity(['run-1']))).toMatchObject({
      state: 'unknown',
      observed: 'unavailable',
      steps: [],
    });

    const disabledStore = new SubagentRunStore(undefined);
    expect(await disabledStore.activeRunIds()).toEqual([]);
    expect(firstRun(await disabledStore.activity(['run-1'])).observed).toBe('unavailable');

    const root = await makeTempDir();
    await mkdir(root, { recursive: true });
    const store = new SubagentRunStore(root);
    expect(await store.activeRunIds()).toEqual([]);
    expect(await store.activeCounts()).toEqual(new Map());
    expect(firstRun(await store.activity(['missing-run'])).observed).toBe('unavailable');
  });

  it('returns unavailable for truncated, invalid, and non-object status.json files', async () => {
    const root = await makeTempDir();
    await mkdir(join(root, 'truncated'), { recursive: true });
    await writeFile(join(root, 'truncated', 'status.json'), '{"state": "run');
    await mkdir(join(root, 'not-object'), { recursive: true });
    await writeFile(join(root, 'not-object', 'status.json'), '[]');
    const store = new SubagentRunStore(root);

    for (const runId of ['truncated', 'not-object']) {
      const run = firstRun(await store.activity([runId]));
      expect(run).toMatchObject({ runId, state: 'unknown', observed: 'unavailable', steps: [] });
    }
  });

  it('returns unavailable for status.json files over 512 KiB', async () => {
    const root = await makeTempDir();
    const huge = {
      state: 'running',
      padding: 'x'.repeat(512 * 1024),
      steps: [{ label: 'Too big', status: 'running' }],
    };
    await writeStatus(root, 'oversized', huge);

    const run = firstRun(await new SubagentRunStore(root).activity(['oversized']));
    expect(run).toMatchObject({ runId: 'oversized', state: 'unknown', observed: 'unavailable' });
  });
});

describe('SubagentRunStore active counts and fingerprint', () => {
  it('counts active runs by resolved parent session path and tolerates bare ids', async () => {
    const root = await makeTempDir();
    const parentDir = await makeTempDir('hurrdurr-parent-sessions-');
    const sessionPath = join(parentDir, 'sessions', 'one.jsonl');
    await writeStatus(root, 'run-a', { state: 'running', sessionId: sessionPath });
    await writeStatus(root, 'run-b', {
      state: 'queued',
      sessionId: join(parentDir, 'sessions', '..', 'sessions', 'one.jsonl'),
    });
    await writeStatus(root, 'run-c', { state: 'running', sessionId: 'bare-session-id' });
    await writeStatus(root, 'run-inactive', { state: 'running', sessionId: sessionPath });
    await markActive(root, 'run-a');
    await markActive(root, 'run-b');
    await markActive(root, 'run-c');
    await markActive(root, 'missing-status');

    const counts = await new SubagentRunStore(root).activeCounts();
    expect(counts.get(sessionPath)).toBe(2);
    expect(counts.get('bare-session-id')).toBe(1);
    expect(counts.size).toBe(2);
  });

  it('counts a live workflow parent and one live child as one', async () => {
    const root = await makeTempDir();
    const sessionId = '/sessions/parent.jsonl';
    await writeStatus(root, 'workflow', { state: 'running', sessionId });
    await writeStatus(root, 'child-1', {
      state: 'running',
      sessionId,
      parentWorkflowRunId: 'workflow',
    });
    await markActive(root, 'workflow');
    await markActive(root, 'child-1');

    const counts = await new SubagentRunStore(root).activeCounts();
    expect(counts.get(sessionId)).toBe(1);
    expect(counts.size).toBe(1);
  });

  it('counts three concurrently live workflow children as three', async () => {
    const root = await makeTempDir();
    const sessionId = '/sessions/parent.jsonl';
    await writeStatus(root, 'workflow', { state: 'running', sessionId });
    await markActive(root, 'workflow');
    for (const childId of ['child-1', 'child-2', 'child-3']) {
      await writeStatus(root, childId, {
        state: 'running',
        sessionId,
        parentWorkflowRunId: 'workflow',
      });
      await markActive(root, childId);
    }

    const counts = await new SubagentRunStore(root).activeCounts();
    expect(counts.get(sessionId)).toBe(3);
  });

  it('counts only leaf live runs for nested workflows', async () => {
    const root = await makeTempDir();
    const sessionId = '/sessions/parent.jsonl';
    await writeStatus(root, 'outer', { state: 'running', sessionId });
    await writeStatus(root, 'nested', {
      state: 'running',
      sessionId,
      parentWorkflowRunId: 'outer',
    });
    await writeStatus(root, 'grandchild', {
      state: 'running',
      sessionId,
      parentWorkflowRunId: 'nested',
    });
    for (const runId of ['outer', 'nested', 'grandchild']) await markActive(root, runId);

    const counts = await new SubagentRunStore(root).activeCounts();
    expect(counts.get(sessionId)).toBe(1);
  });

  it('ignores stale markers whose run state is terminal', async () => {
    const root = await makeTempDir();
    const sessionId = '/sessions/parent.jsonl';
    for (const [runId, state] of [
      ['complete', 'complete'],
      ['failed', 'failed'],
      ['stopped', 'stopped'],
      ['partial', 'partial'],
      ['rejected', 'rejected'],
      ['live', 'running'],
    ] as const) {
      await writeStatus(root, runId, { state, sessionId });
      await markActive(root, runId);
    }

    const counts = await new SubagentRunStore(root).activeCounts();
    expect(counts.get(sessionId)).toBe(1);
  });

  it('ignores markers whose status artifact is unavailable or maps to unknown', async () => {
    const root = await makeTempDir();
    const sessionId = '/sessions/parent.jsonl';
    await writeStatus(root, 'malformed', { state: 'running', sessionId });
    await writeFile(join(root, 'malformed', 'status.json'), '{"state": "run');
    await writeStatus(root, 'unknown-state', { state: 'mystery', sessionId });
    await writeStatus(root, 'oversized', {
      state: 'running',
      sessionId,
      padding: 'x'.repeat(512 * 1024),
    });
    for (const runId of ['malformed', 'missing', 'unknown-state', 'oversized']) {
      await markActive(root, runId);
    }

    const counts = await new SubagentRunStore(root).activeCounts();
    expect(counts).toEqual(new Map());
  });

  it('counts a live child whose parent marker has already been released', async () => {
    const root = await makeTempDir();
    const sessionId = '/sessions/parent.jsonl';
    await writeStatus(root, 'workflow', { state: 'running', sessionId });
    await writeStatus(root, 'orphan-child', {
      state: 'paused',
      sessionId,
      parentWorkflowRunId: 'workflow',
    });
    await markActive(root, 'orphan-child');

    const counts = await new SubagentRunStore(root).activeCounts();
    expect(counts.get(sessionId)).toBe(1);
  });

  it('keeps full parent session paths longer than the display string bound', async () => {
    const root = await makeTempDir();
    const longSessionPath = `/sessions/${'segment-'.repeat(40)}parent.jsonl`;
    expect(longSessionPath.length).toBeGreaterThan(200);
    await writeStatus(root, 'run-long', { state: 'running', sessionId: longSessionPath });
    await markActive(root, 'run-long');

    const counts = await new SubagentRunStore(root).activeCounts();
    expect(counts.get(longSessionPath)).toBe(1);
  });

  it('produces an order-independent fingerprint that changes when a run updates', async () => {
    const root = await makeTempDir();
    await writeStatus(root, 'run-a', { state: 'running', steps: [] });
    await writeStatus(root, 'run-b', { state: 'completed', steps: [] });
    const store = new SubagentRunStore(root);

    const first = await store.fingerprint(['run-b', 'run-a']);
    const second = await store.fingerprint(['run-a', 'run-b']);
    expect(first).toBe(second);
    expect(first).toMatch(/^run-a:\d+(?:\.\d+)?:\d+\|run-b:\d+(?:\.\d+)?:\d+$/);
    expect(await store.fingerprint([])).toBe('');
    expect(await store.fingerprint(['../escape'])).toBe('');
    expect(await store.fingerprint(['run-missing'])).toBe('');

    await writeStatus(root, 'run-a', {
      state: 'running',
      steps: [{ label: 'New step with a longer payload', status: 'running' }],
    });
    expect(await store.fingerprint(['run-a', 'run-b'])).not.toBe(first);

    const missingRoot = new SubagentRunStore(join(root, 'does-not-exist'));
    expect(await missingRoot.fingerprint(['run-a'])).toBe('');
  });

  it('fingerprints every active run beyond the ten-run activity cap', async () => {
    const root = await makeTempDir();
    const ids = Array.from(
      { length: 12 },
      (_, index) => `run-${String(index + 1).padStart(2, '0')}`,
    );
    for (const runId of ids) {
      await writeStatus(root, runId, { state: 'running', steps: [] });
      await markActive(root, runId);
    }
    const store = new SubagentRunStore(root);
    const activeIds = await store.activeRunIds();

    const first = await store.fingerprint(activeIds);
    expect(first.split('|')).toHaveLength(ids.length);

    // The alphabetically-first marker would sit outside activity()'s ten-run display cap;
    // rewriting it must still move the revision so SSE polls and finish notices fire.
    const alphabeticallyFirst = ids[0];
    if (!alphabeticallyFirst) throw new Error('expected at least one run id');
    await writeStatus(root, alphabeticallyFirst, {
      state: 'completed',
      steps: [{ label: 'Finished with a longer status payload', status: 'completed' }],
    });

    expect(await store.fingerprint(activeIds)).not.toBe(first);
  });
});

describe('SubagentRunStore bounds', () => {
  it('caps runs at ten and keeps the most recent transcript ids', async () => {
    const root = await makeTempDir();
    const ids = Array.from({ length: 12 }, (_, index) => `run-${index + 1}`);
    for (const runId of ids) {
      await writeStatus(root, runId, { state: 'running', steps: [] });
    }

    const activity = await new SubagentRunStore(root).activity(ids);
    expect(activity.runs).toHaveLength(10);
    expect(activity.runs.map((run) => run.runId)).toEqual(ids.slice(2));
  });

  it('caps steps at fifty and total nested nodes at one hundred', async () => {
    const root = await makeTempDir();
    await writeStatus(root, 'many-steps', {
      state: 'running',
      steps: Array.from({ length: 70 }, (_, index) => ({
        childId: `step-${index}`,
        label: `Step ${index}`,
        status: 'completed',
      })),
    });
    await writeStatus(root, 'many-children', {
      state: 'running',
      steps: Array.from({ length: 40 }, (_, index) => ({
        childId: `parent-${index}`,
        label: `Parent ${index}`,
        status: 'running',
        children: Array.from({ length: 5 }, (_, child) => ({
          id: `child-${index}-${child}`,
          state: 'running',
        })),
      })),
    });
    const store = new SubagentRunStore(root);

    const manySteps = firstRun(await store.activity(['many-steps']));
    expect(manySteps.steps).toHaveLength(50);

    const manyChildren = firstRun(await store.activity(['many-children']));
    expect(nodeCount(manyChildren.steps)).toBeLessThanOrEqual(100);
    expect(nodeCount(manyChildren.steps)).toBeGreaterThan(50);
  });

  it('truncates every returned string field to 200 characters', async () => {
    const root = await makeTempDir();
    const long = 'x'.repeat(300);
    await writeStatus(root, 'long-fields', {
      label: long,
      sessionName: long,
      mode: long,
      state: 'running',
      currentTool: long,
      error: long,
      steps: [
        {
          childId: 'kid',
          label: long,
          sessionName: long,
          agent: long,
          status: 'running',
          currentTool: long,
          progressText: long,
        },
      ],
    });

    const run = firstRun(await new SubagentRunStore(root).activity(['long-fields']));
    expect(run.label).toHaveLength(200);
    expect(run.mode).toHaveLength(200);
    expect(run.currentTool).toHaveLength(200);
    expect(run.note).toHaveLength(200);
    const step = stepAt(run, 0);
    expect(step.label).toHaveLength(200);
    expect(step.agent).toHaveLength(200);
    expect(step.currentTool).toHaveLength(200);
    expect(step.note).toHaveLength(200);
  });
});

describe('transcriptRunIds', () => {
  function toolItem(name: string, details: unknown, overrides: Partial<ToolItem> = {}): ToolItem {
    return {
      id: `tool-${name}`,
      type: 'tool',
      callId: `call-${name}`,
      name,
      arguments: {},
      timestamp: 1,
      status: 'completed',
      details,
      ...overrides,
    };
  }

  function customItem(customType: string, details: unknown): MessageItem {
    return {
      id: `message-${customType}`,
      type: 'message',
      role: 'custom',
      content: [],
      timestamp: 2,
      customType,
      details,
    };
  }

  it('extracts launch and completion ids while ignoring asyncDir and other tools', () => {
    const items: TranscriptItem[] = [
      toolItem('subagent', { asyncId: 'async-1', runId: 'run-1', asyncDir: '/secret/run-1' }),
      toolItem('subagent', { runId: 'run-2', asyncDir: '/secret/run-2' }),
      toolItem('subagent', { asyncDir: '/secret/only-dir' }),
      toolItem('read', { runId: 'not-a-subagent' }),
      customItem('subagent-notify', {
        runs: [
          { runId: 'notify-1', workflowRunId: 'workflow-1', asyncDir: '/secret/notify-1' },
          { workflowRunId: 'workflow-2', asyncDir: '/secret/notify-2' },
        ],
        workflowChildren: {
          children: [
            { childId: 'child-1', runId: 'child-run-1' },
            { childId: 'child-2', runId: 'child-run-2' },
            { childId: 'no-run' },
          ],
        },
      }),
      customItem('subagent-incremental-child-notify', { runs: [{ runId: 'ignored' }] }),
      customItem('other', { runs: [{ runId: 'ignored-other' }] }),
      {
        id: 'assistant',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'hi' }],
        timestamp: 3,
      },
    ];

    expect(transcriptRunIds(items)).toEqual([
      'async-1',
      'run-2',
      'notify-1',
      'workflow-2',
      'child-run-1',
      'child-run-2',
    ]);
  });

  it('deduplicates ids and never emits paths from asyncDir', () => {
    const items: TranscriptItem[] = [
      toolItem('subagent', { runId: 'same', asyncDir: '/tmp/secret/async' }),
      customItem('subagent-notify', {
        runs: [{ runId: 'same', asyncDir: '/tmp/secret/async' }],
      }),
    ];

    const ids = transcriptRunIds(items);
    expect(ids).toEqual(['same']);
    expect(JSON.stringify(ids)).not.toContain('/tmp');
  });

  it('returns nothing for transcripts without subagent records', () => {
    const items: TranscriptItem[] = [toolItem('read', { runId: 'x' })];
    expect(transcriptRunIds(items)).toEqual([]);
    expect(transcriptRunIds([])).toEqual([]);
  });

  it('collects run ids already reported by foreground results and wait completions', () => {
    const items: TranscriptItem[] = [
      toolItem('subagent', {
        mode: 'single',
        results: [
          { runId: 'fg-1', usage: { input: 10, output: 5, cost: 0.01 } },
          { runId: 'fg-2' },
        ],
      }),
      toolItem('bg_wait', {
        mode: 'management',
        completions: [{ runId: 'async-1', results: [{ runId: 'async-child-1' }] }],
      }),
      // A bare async launch acknowledgement reports no child usage yet.
      toolItem('subagent', { mode: 'single', asyncId: 'launch-only-1', results: [] }),
      // Completion notices are custom messages, not tool results: not counted here.
      customItem('subagent-notify', { runs: [{ runId: 'notify-only-1' }] }),
    ];

    expect(transcriptCountedRunIds(items)).toEqual(['fg-1', 'fg-2', 'async-1', 'async-child-1']);
  });

  it('omits malformed and tool-calls ids before projection', async () => {
    const items: TranscriptItem[] = [
      toolItem('subagent', { runId: '/home/person/secret-project/run' }),
      toolItem('subagent', { asyncId: '../escape' }),
      toolItem('subagent', { runId: 'tool-calls' }),
      toolItem('subagent', { runId: 'valid-run' }),
      customItem('subagent-notify', {
        runs: [{ runId: '/etc/passwd' }],
        workflowChildren: { children: [{ childId: 'bad', runId: 'bad id' }] },
      }),
    ];

    const ids = transcriptRunIds(items);
    expect(ids).toEqual(['valid-run']);

    const root = await makeTempDir();
    const activity = await new SubagentRunStore(root).activity([...ids, '/home/person/secret']);
    expect(JSON.stringify(activity)).not.toContain('/');
  });
});

describe('SubagentRunStore run costs', () => {
  it('projects totalCost onto the run and its steps', async () => {
    const root = await makeTempDir();
    const runId = 'cost-run-1';
    await writeStatus(root, runId, {
      runId,
      mode: 'single',
      state: 'complete',
      totalCost: { inputTokens: 300, outputTokens: 60, costUsd: 0.03 },
      steps: [
        {
          childId: 'step-1',
          agent: 'worker',
          status: 'complete',
          tokens: { input: 300, output: 60, total: 360 },
          totalCost: { inputTokens: 300, outputTokens: 60, costUsd: 0.03 },
        },
      ],
    });

    const run = firstRun(await new SubagentRunStore(root).activity([runId]));
    expect(run.costUsd).toBe(0.03);
    expect(stepAt(run, 0).costUsd).toBe(0.03);
  });

  it('sums settled step costs when the run has no top-level totalCost yet', async () => {
    const root = await makeTempDir();
    const runId = 'cost-run-running';
    await writeStatus(root, runId, {
      runId,
      mode: 'parallel',
      state: 'running',
      steps: [
        {
          childId: 'step-1',
          agent: 'worker',
          status: 'complete',
          totalCost: { inputTokens: 100, outputTokens: 20, costUsd: 0.01 },
        },
        { childId: 'step-2', agent: 'reviewer', status: 'running' },
        {
          childId: 'step-3',
          agent: 'worker',
          status: 'complete',
          totalCost: { inputTokens: 200, outputTokens: 40, costUsd: 0.02 },
        },
      ],
    });
    const store = new SubagentRunStore(root);

    expect(firstRun(await store.activity([runId])).costUsd).toBeCloseTo(0.03);
    await expect(store.runCosts([runId])).resolves.toEqual([
      { runId, inputTokens: 300, outputTokens: 60, costUsd: 0.03 },
    ]);
  });

  it('returns cost summaries only for reported runs with recorded usage', async () => {
    const root = await makeTempDir();
    await writeStatus(root, 'cost-child', {
      runId: 'cost-child',
      mode: 'single',
      state: 'complete',
      parentWorkflowRunId: 'cost-workflow',
      totalCost: { inputTokens: 10, outputTokens: 5, costUsd: 0.001 },
      steps: [],
    });
    await writeStatus(root, 'cost-free', {
      runId: 'cost-free',
      mode: 'single',
      state: 'complete',
      steps: [{ childId: 's', agent: 'worker', status: 'complete' }],
    });
    const store = new SubagentRunStore(root);

    await expect(store.runCosts(['cost-child', 'cost-free', 'cost-missing'])).resolves.toEqual([
      {
        runId: 'cost-child',
        inputTokens: 10,
        outputTokens: 5,
        costUsd: 0.001,
        parentWorkflowRunId: 'cost-workflow',
      },
    ]);
  });

  it('skips already-counted runs so tool-result usage is never doubled', () => {
    const summaries: SubagentRunCost[] = [
      { runId: 'counted', inputTokens: 100, outputTokens: 20, costUsd: 0.01 },
      { runId: 'fresh', inputTokens: 200, outputTokens: 40, costUsd: 0.02 },
    ];

    expect(uncountedAsyncCost(summaries, new Set(['counted']))).toEqual({
      inputTokens: 200,
      outputTokens: 40,
      costUsd: 0.02,
    });
  });

  it('counts workflow children instead of their parent, and a lone parent when children are absent', () => {
    const parent: SubagentRunCost = {
      runId: 'workflow-1',
      inputTokens: 300,
      outputTokens: 60,
      costUsd: 0.03,
    };
    const children: SubagentRunCost[] = [
      {
        runId: 'child-1',
        inputTokens: 100,
        outputTokens: 20,
        costUsd: 0.01,
        parentWorkflowRunId: 'workflow-1',
      },
      {
        runId: 'child-2',
        inputTokens: 200,
        outputTokens: 40,
        costUsd: 0.02,
        parentWorkflowRunId: 'workflow-1',
      },
    ];

    expect(uncountedAsyncCost([parent, ...children], new Set())).toEqual({
      inputTokens: 300,
      outputTokens: 60,
      costUsd: 0.03,
    });
    expect(uncountedAsyncCost([parent], new Set())).toEqual({
      inputTokens: 300,
      outputTokens: 60,
      costUsd: 0.03,
    });
    expect(uncountedAsyncCost([parent, ...children], new Set(['child-1', 'child-2']))).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 0,
    });
  });
});

describe('SubagentRunStore output artifacts', () => {
  it('reads completed worker output artifacts by run id inside the session artifacts directory', async () => {
    const sessionsRoot = await makeTempDir('hurrdurr-sessions-');
    const sessionDir = join(sessionsRoot, '--demo--');
    const artifactsDir = join(sessionDir, 'subagent-artifacts');
    await mkdir(artifactsDir, { recursive: true });
    const sessionPath = join(sessionDir, 'fixture.jsonl');
    await writeFile(sessionPath, '{}\n');

    const runId = 'run-artifact-1';
    const largeRunId = 'run-artifact-2';
    const escapedRunId = 'run-artifact-3';
    await writeFile(join(artifactsDir, `${runId}_worker_input.md`), 'secret input');
    await writeFile(join(artifactsDir, `${runId}_worker_output.md`), '# Report\n\nAll good.');
    await writeFile(join(artifactsDir, `${largeRunId}_reviewer_output.md`), 'x'.repeat(70_000));
    const outside = join(sessionsRoot, 'outside.md');
    await writeFile(outside, 'outside secret');
    await symlink(outside, join(artifactsDir, `${escapedRunId}_worker_output.md`));

    const store = new SubagentRunStore(undefined, sessionsRoot);
    const artifacts = await store.artifacts(
      [runId, largeRunId, escapedRunId, '../escape'],
      sessionPath,
    );

    expect(Object.keys(artifacts).sort()).toEqual([runId, largeRunId].sort());
    expect(artifacts[runId]).toEqual({
      text: '# Report\n\nAll good.',
      truncated: false,
      bytes: 19,
    });
    expect(artifacts[largeRunId]?.text).toHaveLength(64 * 1024);
    expect(artifacts[largeRunId]?.truncated).toBe(true);
    expect(artifacts[largeRunId]?.bytes).toBe(70_000);
    expect(JSON.stringify(artifacts)).not.toContain(outside);
    expect(JSON.stringify(artifacts)).not.toContain(sessionPath);
  });

  it('refuses sessions outside the configured sessions root and escaped artifacts directories', async () => {
    const sessionsRoot = await makeTempDir('hurrdurr-sessions-');
    const outsideDir = await makeTempDir('hurrdurr-outside-');
    await writeFile(join(outsideDir, 'run-1_worker_output.md'), 'outside');
    const outsideSession = join(outsideDir, 'session.jsonl');
    await writeFile(outsideSession, '{}\n');

    const insideDir = join(sessionsRoot, '--demo--');
    await mkdir(insideDir, { recursive: true });
    await symlink(outsideDir, join(insideDir, 'subagent-artifacts'));
    const insideSession = join(insideDir, 'fixture.jsonl');
    await writeFile(insideSession, '{}\n');

    const store = new SubagentRunStore(undefined, sessionsRoot);
    expect(await store.artifacts(['run-1'], outsideSession)).toEqual({});
    expect(await store.artifacts(['run-1'], insideSession)).toEqual({});
    expect(await new SubagentRunStore().artifacts(['run-1'], insideSession)).toEqual({});
  });

  it('extracts nested child output run ids for artifact lookup only', () => {
    const tool: ToolItem = {
      id: 'tool-1',
      type: 'tool',
      callId: 'call-1',
      name: 'subagent',
      arguments: { workflow: '/workflows/review.js' },
      timestamp: 1,
      status: 'completed',
      details: { asyncId: 'workflow-run' },
    };
    const notice: MessageItem = {
      id: 'notice-1',
      type: 'message',
      role: 'custom',
      customType: 'subagent-notify',
      content: [{ type: 'text', text: 'Background task completed' }],
      timestamp: 2,
      details: {
        runs: [
          {
            workflowRunId: 'workflow-run',
            childRuns: [{ runId: 'child-run-1' }, { runId: '../escape' }],
            childOutputs: [{ runId: 'child-run-2' }],
          },
        ],
      },
    };

    expect(transcriptRunIds([tool, notice])).toEqual(['workflow-run']);
    expect(transcriptArtifactRunIds([tool, notice]).sort()).toEqual([
      'child-run-1',
      'child-run-2',
      'workflow-run',
    ]);
  });
});

describe('SubagentRunStore structured output', () => {
  it('projects bounded serialized structured output for steps and runs', async () => {
    const root = await makeTempDir();
    const runId = 'structured-run-1';
    const structured = {
      verdict: 'ok',
      summary: 'All checks passed.',
      findings: [
        {
          severity: 'P2',
          title: 'Minor note',
          location: 'src/example.ts:10',
          evidence: 'Observed detail.',
          requiredFix: 'Optional cleanup.',
        },
      ],
    };
    await writeStatus(root, runId, {
      runId,
      state: 'completed',
      structuredOutput: { status: 'final-run-result' },
      steps: [
        {
          workflowKey: 'review',
          runId: 'child-run-1',
          agent: 'reviewer',
          status: 'completed',
          structuredOutput: JSON.stringify(structured),
        },
        {
          workflowKey: 'huge',
          runId: 'child-run-2',
          agent: 'worker',
          status: 'completed',
          structuredOutput: 'x'.repeat(70_000),
        },
      ],
    });

    const store = new SubagentRunStore(root);
    const activity = await store.activity([runId]);
    const run = firstRun(activity);

    expect(run.structuredOutput).toContain('final-run-result');
    expect(JSON.parse(stepAt(run, 0).structuredOutput ?? '')).toEqual(structured);
    expect(stepAt(run, 0).runId).toBe('child-run-1');
    expect(stepAt(run, 1).structuredOutput).toHaveLength(64 * 1024);
  });

  it('reads workflow children structured outputs from their own run artifacts', async () => {
    const root = await makeTempDir();
    const parentId = 'parent-workflow';
    const childId = 'child-review';
    await writeStatus(root, parentId, {
      runId: parentId,
      state: 'completed',
      steps: [
        {
          workflowKey: 'item-1.review-1',
          runId: childId,
          agent: 'work-item-reviewer',
          status: 'completed',
        },
      ],
    });
    await writeStatus(root, childId, {
      runId: childId,
      state: 'completed',
      steps: [
        {
          agent: 'work-item-reviewer',
          status: 'complete',
          structuredOutput: JSON.stringify({ verdict: 'ok', summary: 'Done.' }),
        },
      ],
    });

    const store = new SubagentRunStore(root);
    const parent = firstRun(await store.activity([parentId]));
    expect(stepAt(parent, 0).structuredOutput).toBeUndefined();
    expect(await store.structuredOutputs([stepAt(parent, 0).runId ?? ''])).toEqual({
      [childId]: JSON.stringify({ verdict: 'ok', summary: 'Done.' }),
    });
  });
});

describe('SubagentRunStore live step prompts', () => {
  async function makeSessionFixture(): Promise<{
    runRoot: string;
    sessionsRoot: string;
    sessionPath: string;
  }> {
    const runRoot = await makeTempDir();
    const sessionsRoot = await makeTempDir('hurrdurr-sessions-');
    const sessionDir = join(sessionsRoot, '--demo--');
    await mkdir(sessionDir, { recursive: true });
    const sessionPath = join(sessionDir, 'fixture.jsonl');
    await writeFile(sessionPath, '{}\n');
    return { runRoot, sessionsRoot, sessionPath };
  }

  it('projects a live workflow child prompt from the first user message only', async () => {
    const { runRoot, sessionsRoot, sessionPath } = await makeSessionFixture();
    const parentRunId = 'prompt-workflow-parent';
    const childRunId = 'prompt-child-1';
    const childSession = await writeChildSession(sessionPath, childRunId, [
      { type: 'text', text: 'Implement the widget' },
      { type: 'text', text: 'Then run the tests.' },
    ]);
    await writeStatus(runRoot, parentRunId, {
      runId: parentRunId,
      state: 'running',
      steps: [
        {
          workflowKey: 'item-1.implement',
          runId: childRunId,
          agent: 'worker',
          label: 'Implement',
          status: 'running',
          description: '[prompt redacted]',
          sessionFile: childSession,
        },
      ],
    });

    const store = new SubagentRunStore(runRoot, sessionsRoot);
    const prompts = await store.prompts([parentRunId], sessionPath);

    expect(prompts).toEqual({ [childRunId]: 'Implement the widget\nThen run the tests.' });
    const serialized = JSON.stringify(prompts);
    expect(serialized).not.toContain(childSession);
    expect(serialized).not.toContain(sessionsRoot);
    expect(serialized).not.toContain('later message');
    // The activity projection alone never carries the child-session prompt.
    expect(stepAt(firstRun(await store.activity([parentRunId])), 0).prompt).toBeUndefined();
  });

  it('reads a live child prompt through a symlinked sessions-root alias', async () => {
    const { runRoot, sessionsRoot, sessionPath } = await makeSessionFixture();
    const aliasRoot = await makeTempDir('hurrdurr-sessions-alias-');
    const alias = join(aliasRoot, 'sessions');
    await symlink(sessionsRoot, alias);
    const runId = 'prompt-alias-run';
    const childRunId = 'prompt-alias-child';
    const realChildSession = await writeChildSession(sessionPath, childRunId, [
      { type: 'text', text: 'Alias prompt' },
    ]);
    const aliasChildSession = join(alias, relative(sessionsRoot, realChildSession));
    await writeStatus(runRoot, runId, {
      runId,
      state: 'running',
      steps: [
        {
          workflowKey: 'step-1',
          runId: childRunId,
          agent: 'worker',
          label: 'Alias',
          status: 'running',
          description: '[prompt redacted]',
          sessionFile: aliasChildSession,
        },
      ],
    });

    const store = new SubagentRunStore(runRoot, sessionsRoot);
    expect(await store.prompts([runId], sessionPath)).toEqual({ [childRunId]: 'Alias prompt' });
    const aliasSessionPath = join(alias, '--demo--', 'fixture.jsonl');
    expect(await store.prompts([runId], aliasSessionPath)).toEqual({
      [childRunId]: 'Alias prompt',
    });
  });

  it('falls back to the owning run id for a live single run without a step run id', async () => {
    const { runRoot, sessionsRoot, sessionPath } = await makeSessionFixture();
    const runId = 'prompt-single-run';
    const childSession = await writeChildSession(sessionPath, runId, [
      { type: 'text', text: 'Run the single worker task' },
    ]);
    await writeStatus(runRoot, runId, {
      runId,
      mode: 'single',
      state: 'running',
      steps: [
        {
          agent: 'worker',
          label: 'Implement',
          status: 'running',
          description: '[prompt redacted]',
          sessionFile: childSession,
        },
      ],
    });

    const store = new SubagentRunStore(runRoot, sessionsRoot);
    expect(await store.prompts([runId], sessionPath)).toEqual({
      [runId]: 'Run the single worker task',
    });
  });

  it('uses a real step description as the prompt without reading the child session file', async () => {
    const { runRoot, sessionsRoot, sessionPath } = await makeSessionFixture();
    const runId = 'prompt-description-run';
    const childRunId = 'prompt-description-child';
    const childSession = await writeChildSession(sessionPath, childRunId, [
      { type: 'text', text: 'Prompt from the child session file' },
    ]);
    await writeStatus(runRoot, runId, {
      runId,
      state: 'running',
      steps: [
        {
          workflowKey: 'step-1',
          runId: childRunId,
          agent: 'worker',
          label: 'Implement',
          status: 'running',
          description: 'Implement the description prompt',
          sessionFile: childSession,
        },
      ],
    });

    const store = new SubagentRunStore(runRoot, sessionsRoot);
    const run = firstRun(await store.activity([runId]));
    expect(stepAt(run, 0).prompt).toBe('Implement the description prompt');
    expect(await store.prompts([runId], sessionPath)).toEqual({
      [childRunId]: 'Implement the description prompt',
    });
  });

  it('skips terminal, unknown, and fileless live steps without reading child session files', async () => {
    const { runRoot, sessionsRoot, sessionPath } = await makeSessionFixture();
    const runId = 'prompt-terminal-run';
    const statuses = ['completed', 'failed', 'stopped', 'partial', 'mystery'];
    const steps: Record<string, unknown>[] = await Promise.all(
      statuses.map(async (status, index) => {
        const childRunId = `prompt-terminal-child-${index}`;
        const childSession = await writeChildSession(sessionPath, childRunId, [
          { type: 'text', text: `Prompt for ${status}` },
        ]);
        return {
          workflowKey: `step-${index + 1}`,
          runId: childRunId,
          agent: 'worker',
          label: status,
          status,
          description: `Prompt for ${status}`,
          sessionFile: childSession,
        };
      }),
    );
    steps.push({
      workflowKey: 'step-queued',
      runId: 'prompt-queued-child',
      agent: 'worker',
      label: 'Queued',
      status: 'pending',
      description: '[prompt redacted]',
    });
    await writeStatus(runRoot, runId, { runId, state: 'running', steps });

    const store = new SubagentRunStore(runRoot, sessionsRoot);
    expect(await store.prompts([runId], sessionPath)).toEqual({});
    const activity = await store.activity([runId]);
    expect(firstRun(activity).steps.every((step) => step.prompt === undefined)).toBe(true);
    // A session outside the configured sessions root yields no prompts.
    expect(await store.prompts([runId], join(sessionsRoot, 'other.jsonl'))).toEqual({});
    expect(await new SubagentRunStore(runRoot).prompts([runId], sessionPath)).toEqual({});
  });

  it('ignores relative, escaping, symlinked, out-of-root, directory, and oversized session files', async () => {
    const { runRoot, sessionsRoot, sessionPath } = await makeSessionFixture();
    const runId = 'prompt-containment-run';
    const validChild = 'prompt-valid-child';
    const validSession = await writeChildSession(sessionPath, validChild, [
      { type: 'text', text: 'Valid child prompt' },
    ]);

    const outsideRoot = await makeTempDir('hurrdurr-outside-');
    const outsideSession = join(outsideRoot, 'session.jsonl');
    await writeFile(
      outsideSession,
      `${JSON.stringify({ type: 'session', version: 3, id: 'outside' })}\n${JSON.stringify(
        userMessageEntry([{ type: 'text', text: 'Outside secret prompt' }]),
      )}\n`,
    );

    const escapedInsideRoot = join(dirname(sessionPath), 'escaped.jsonl');
    await writeFile(
      escapedInsideRoot,
      `${JSON.stringify(userMessageEntry([{ type: 'text', text: 'Escaped sibling prompt' }]))}\n`,
    );

    const symlinkSession = childSessionPath(sessionPath, 'prompt-symlink-child');
    await mkdir(dirname(symlinkSession), { recursive: true });
    await symlink(outsideSession, symlinkSession);

    const directorySession = childSessionPath(sessionPath, 'prompt-directory-child');
    await mkdir(directorySession, { recursive: true });

    const largeSession = childSessionPath(sessionPath, 'prompt-large-child');
    await mkdir(dirname(largeSession), { recursive: true });
    await writeFile(
      largeSession,
      `${JSON.stringify({ type: 'session', version: 3, id: 'large' })}\n${'x'.repeat(70 * 1024)}\n${JSON.stringify(
        userMessageEntry([{ type: 'text', text: 'Late prompt' }]),
      )}\n`,
    );

    const files = [
      validSession,
      'fixture/prompt-valid-child/run-0/session.jsonl',
      join(dirname(sessionPath), 'fixture', '..', 'escaped.jsonl'),
      symlinkSession,
      outsideSession,
      directorySession,
      largeSession,
    ];
    await writeStatus(runRoot, runId, {
      runId,
      state: 'running',
      steps: files.map((sessionFile, index) => ({
        workflowKey: `step-${index + 1}`,
        runId: `prompt-child-${index}`,
        agent: 'worker',
        label: `Child ${index}`,
        status: 'running',
        description: '[prompt redacted]',
        sessionFile,
      })),
    });

    const store = new SubagentRunStore(runRoot, sessionsRoot);
    const prompts = await store.prompts([runId], sessionPath);
    expect(prompts).toEqual({ 'prompt-child-0': 'Valid child prompt' });
    const serialized = JSON.stringify(prompts);
    expect(serialized).not.toContain(outsideRoot);
    expect(serialized).not.toContain(sessionsRoot);
    expect(serialized).not.toContain('secret');
  });

  it('yields no prompt when the first user message has no text blocks or none is within the read bound', async () => {
    const { runRoot, sessionsRoot, sessionPath } = await makeSessionFixture();
    const runId = 'prompt-missing-run';

    const noUserSession = childSessionPath(sessionPath, 'prompt-no-user');
    await mkdir(dirname(noUserSession), { recursive: true });
    await writeFile(
      noUserSession,
      `${JSON.stringify({ type: 'session', version: 3, id: 'no-user' })}\n${JSON.stringify({
        type: 'message',
        id: 'assistant-1',
        parentId: null,
        message: { role: 'assistant', content: [{ type: 'text', text: 'Only an assistant' }] },
      })}\n`,
    );

    const noTextSession = childSessionPath(sessionPath, 'prompt-no-text');
    await mkdir(dirname(noTextSession), { recursive: true });
    await writeFile(
      noTextSession,
      `${JSON.stringify({ type: 'session', version: 3, id: 'no-text' })}\n${JSON.stringify(
        userMessageEntry([{ type: 'image', data: 'image-data' }]),
      )}\n${JSON.stringify(userMessageEntry([{ type: 'text', text: 'Second user message' }]))}\n`,
    );

    const lateUserSession = childSessionPath(sessionPath, 'prompt-late-user');
    await mkdir(dirname(lateUserSession), { recursive: true });
    await writeFile(
      lateUserSession,
      `${JSON.stringify({ type: 'session', version: 3, id: 'late-user' })}\n${'y'.repeat(70 * 1024)}\n${JSON.stringify(
        userMessageEntry([{ type: 'text', text: 'Too late' }]),
      )}\n`,
    );

    await writeStatus(runRoot, runId, {
      runId,
      state: 'running',
      steps: [noUserSession, noTextSession, lateUserSession].map((sessionFile, index) => ({
        workflowKey: `step-${index + 1}`,
        runId: `prompt-empty-child-${index}`,
        agent: 'worker',
        label: `Child ${index}`,
        status: 'running',
        description: '[prompt redacted]',
        sessionFile,
      })),
    });

    const store = new SubagentRunStore(runRoot, sessionsRoot);
    expect(await store.prompts([runId], sessionPath)).toEqual({});
  });

  it('bounds a long child prompt to 16 KiB', async () => {
    const { runRoot, sessionsRoot, sessionPath } = await makeSessionFixture();
    const runId = 'prompt-long-run';
    const childRunId = 'prompt-long-child';
    const childSession = await writeChildSession(sessionPath, childRunId, [
      { type: 'text', text: 'z'.repeat(20 * 1024) },
    ]);
    await writeStatus(runRoot, runId, {
      runId,
      state: 'running',
      steps: [
        {
          workflowKey: 'step-1',
          runId: childRunId,
          agent: 'worker',
          label: 'Long',
          status: 'running',
          description: '[prompt redacted]',
          sessionFile: childSession,
        },
      ],
    });

    const store = new SubagentRunStore(runRoot, sessionsRoot);
    const prompts = await store.prompts([runId], sessionPath);
    expect(prompts[childRunId]).toHaveLength(16 * 1024);
  });

  it('reuses cached prompts for unchanged child session files and rechecks missing ones', async () => {
    const { runRoot, sessionsRoot, sessionPath } = await makeSessionFixture();
    const runId = 'prompt-cache-run';
    const childRunId = 'prompt-cache-child';
    const childSession = childSessionPath(sessionPath, childRunId);
    await writeStatus(runRoot, runId, {
      runId,
      state: 'running',
      steps: [
        {
          workflowKey: 'step-1',
          runId: childRunId,
          agent: 'worker',
          label: 'Cached',
          status: 'running',
          description: '[prompt redacted]',
          sessionFile: childSession,
        },
      ],
    });

    const store = new SubagentRunStore(runRoot, sessionsRoot);
    expect(await store.prompts([runId], sessionPath)).toEqual({});

    await writeChildSession(sessionPath, childRunId, [{ type: 'text', text: 'First prompt' }]);
    expect(await store.prompts([runId], sessionPath)).toEqual({ [childRunId]: 'First prompt' });
    expect(await store.prompts([runId], sessionPath)).toEqual({ [childRunId]: 'First prompt' });

    await writeChildSession(sessionPath, childRunId, [{ type: 'text', text: 'Updated prompt' }]);
    expect(await store.prompts([runId], sessionPath)).toEqual({ [childRunId]: 'Updated prompt' });
  });

  it('keeps prompts for the newest referenced runs when the transcript exceeds the run-id bound', async () => {
    const { runRoot, sessionsRoot, sessionPath } = await makeSessionFixture();
    const runIds = Array.from(
      { length: 70 },
      (_, index) => `prompt-bulk-${String(index).padStart(2, '0')}`,
    );
    await writeStatus(runRoot, 'prompt-bulk-00', {
      runId: 'prompt-bulk-00',
      state: 'running',
      steps: [
        {
          workflowKey: 'step-1',
          runId: 'prompt-bulk-oldest-child',
          agent: 'worker',
          label: 'Oldest',
          status: 'running',
          description: 'Oldest prompt',
        },
      ],
    });
    await writeStatus(runRoot, 'prompt-bulk-69', {
      runId: 'prompt-bulk-69',
      state: 'running',
      steps: [
        {
          workflowKey: 'step-1',
          runId: 'prompt-bulk-newest-child',
          agent: 'worker',
          label: 'Newest',
          status: 'running',
          description: 'Newest prompt',
        },
      ],
    });

    const store = new SubagentRunStore(runRoot, sessionsRoot);
    expect(await store.prompts(runIds, sessionPath)).toEqual({
      'prompt-bulk-newest-child': 'Newest prompt',
    });
  });

  it('reads at most 64 distinct child session files, newest run and step first', async () => {
    const { runRoot, sessionsRoot, sessionPath } = await makeSessionFixture();
    const runIds = ['prompt-files-run-0', 'prompt-files-run-1', 'prompt-files-run-2'];
    for (const runId of runIds) {
      const steps: Record<string, unknown>[] = [];
      for (let index = 1; index <= 30; index += 1) {
        const childRunId = `${runId}-child-${String(index).padStart(2, '0')}`;
        const childSession = await writeChildSession(sessionPath, childRunId, [
          { type: 'text', text: `Prompt ${childRunId}` },
        ]);
        steps.push({
          workflowKey: `step-${index}`,
          runId: childRunId,
          agent: 'worker',
          label: `Step ${index}`,
          status: 'running',
          description: '[prompt redacted]',
          sessionFile: childSession,
        });
      }
      await writeStatus(runRoot, runId, { runId, state: 'running', steps });
    }

    const prototype = SubagentRunStore.prototype as unknown as {
      childSessionPrompt: (sessionFile: string, owned: unknown) => Promise<string | undefined>;
    };
    const readPrompt = vi.spyOn(prototype, 'childSessionPrompt');
    try {
      const store = new SubagentRunStore(runRoot, sessionsRoot);
      const prompts = await store.prompts(runIds, sessionPath);
      expect(readPrompt).toHaveBeenCalledTimes(64);
      expect(Object.keys(prompts)).toHaveLength(64);
      // The newest run and newest steps win the file budget; the oldest run is dropped.
      expect(prompts['prompt-files-run-2-child-01']).toBe('Prompt prompt-files-run-2-child-01');
      expect(prompts['prompt-files-run-1-child-01']).toBe('Prompt prompt-files-run-1-child-01');
      expect(prompts['prompt-files-run-0-child-30']).toBe('Prompt prompt-files-run-0-child-30');
      expect(prompts['prompt-files-run-0-child-27']).toBe('Prompt prompt-files-run-0-child-27');
      expect(prompts['prompt-files-run-0-child-01']).toBeUndefined();
    } finally {
      readPrompt.mockRestore();
    }
  });

  it('bounds the total returned prompt characters to 256 KiB', async () => {
    const { runRoot, sessionsRoot, sessionPath } = await makeSessionFixture();
    const runId = 'prompt-char-budget-run';
    const steps: Record<string, unknown>[] = [];
    for (let index = 0; index < 20; index += 1) {
      const marker = String.fromCharCode(65 + index);
      steps.push({
        workflowKey: `step-${index + 1}`,
        runId: `prompt-char-budget-child-${index}`,
        agent: 'worker',
        label: `Step ${index + 1}`,
        status: 'running',
        description: `${marker}${'x'.repeat(16 * 1024 - 1)}`,
      });
    }
    await writeStatus(runRoot, runId, { runId, state: 'running', steps });

    const store = new SubagentRunStore(runRoot, sessionsRoot);
    const prompts = await store.prompts([runId], sessionPath);
    const values = Object.values(prompts);
    expect(values).toHaveLength(16);
    expect(values.reduce((total, value) => total + value.length, 0)).toBe(256 * 1024);
    expect(prompts['prompt-char-budget-child-19']).toBeDefined();
    expect(prompts['prompt-char-budget-child-0']).toBeUndefined();
  });
});
