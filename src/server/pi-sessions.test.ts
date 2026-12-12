import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SessionManager, type FileEntry, type SessionInfo } from '@earendil-works/pi-coding-agent';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MessageItem, SessionSummary, ToolItem } from '../shared/types';
import {
  PiSessionStore,
  projectContextUsage,
  projectTranscript,
  toHistorySummary,
} from './pi-sessions';
import { imageIdFor, type ProjectedImage } from './transcript-images';

const summary: SessionSummary = {
  id: 'history:test',
  kind: 'history',
  name: 'Test',
  cwd: '/tmp/project',
  preview: 'Hello',
  messageCount: 3,
  modified: '2026-01-01T00:00:00.000Z',
};

function entry(value: Record<string, unknown>): FileEntry {
  return value as unknown as FileEntry;
}

describe('projectTranscript', () => {
  it('keeps error-only assistant messages and their error text', () => {
    const result = projectTranscript(
      [
        entry({
          type: 'message',
          id: 'failed',
          parentId: null,
          timestamp: '2026-01-01T00:00:00.000Z',
          message: {
            role: 'assistant',
            content: [],
            stopReason: 'error',
            errorMessage: 'Provider rate limit exceeded',
            timestamp: 1,
          },
        }),
      ],
      summary,
    );

    expect(result.items).toEqual([
      expect.objectContaining({
        id: 'failed',
        type: 'message',
        role: 'assistant',
        stopReason: 'error',
        errorMessage: 'Provider rate limit exceeded',
      }),
    ]);
  });

  it('pairs tool calls with results and derives usage from token components', () => {
    const result = projectTranscript(
      [
        entry({ type: 'session', version: 3, id: 'session', cwd: '/tmp/project' }),
        entry({
          type: 'message',
          id: 'a',
          parentId: null,
          timestamp: '2026-01-01T00:00:00.000Z',
          message: { role: 'user', content: 'Hello', timestamp: 1 },
        }),
        entry({
          type: 'message',
          id: 'b',
          parentId: 'a',
          timestamp: '2026-01-01T00:00:01.000Z',
          message: {
            role: 'assistant',
            provider: 'openai',
            model: 'gpt-test',
            content: [
              { type: 'text', text: 'Working' },
              { type: 'thinking', thinking: 'Checking the file first.' },
              { type: 'thinking', thinking: '', redacted: true },
              { type: 'toolCall', id: 'call-1', name: 'edit', arguments: { path: 'a.ts' } },
            ],
            usage: {
              input: 10,
              output: 5,
              cacheRead: 2,
              cacheWrite: 1,
              reasoning: 3,
              totalTokens: 1_800,
              cost: { total: 0.25 },
            },
            stopReason: 'toolUse',
            timestamp: 2,
          },
        }),
        entry({
          type: 'message',
          id: 'c',
          parentId: 'b',
          timestamp: '2026-01-01T00:00:02.000Z',
          message: {
            role: 'toolResult',
            toolCallId: 'call-1',
            toolName: 'edit',
            content: [{ type: 'text', text: 'Done' }],
            details: { diff: '@@ diff' },
            isError: false,
            timestamp: 3,
          },
        }),
        entry({
          type: 'usage',
          id: 'd',
          parentId: 'c',
          timestamp: '2026-01-01T00:00:03.000Z',
          kind: 'cache_warm',
          usage: { totalTokens: 100, cost: { total: 0.05 } },
        }),
      ],
      summary,
    );

    expect(result.items).toHaveLength(3);
    const assistant = result.items[1] as MessageItem;
    expect(assistant.role).toBe('assistant');
    expect(assistant.content).toEqual([
      { type: 'text', text: 'Working' },
      { type: 'thinking', text: 'Checking the file first.' },
    ]);
    const tool = result.items[2] as ToolItem;
    expect(tool.status).toBe('completed');
    expect(tool.result).toEqual([{ type: 'text', text: 'Done' }]);
    expect(tool.details).toEqual({ diff: '@@ diff' });
    expect(result.stats).toMatchObject({
      model: 'openai/gpt-test',
      // Pi derives totals from components; the standalone legacy record has no components.
      usage: { input: 10, output: 5, totalTokens: 118, cost: 0.3 },
    });
  });

  it('retains subagent lifecycle details while filtering other hidden custom messages', () => {
    const result = projectTranscript(
      [
        entry({
          type: 'custom_message',
          id: 'completion',
          parentId: null,
          timestamp: '2026-01-01T00:00:00.000Z',
          customType: 'subagent-notify',
          content: 'Background task completed: **Explore**',
          display: false,
          details: { runs: [{ runId: 'run-1', agent: 'Explore', status: 'completed' }] },
        }),
        entry({
          type: 'custom_message',
          id: 'hidden',
          parentId: 'completion',
          timestamp: '2026-01-01T00:00:01.000Z',
          customType: 'internal-extension-state',
          content: 'Do not project this',
          display: false,
        }),
        entry({
          type: 'custom_message',
          id: 'request',
          parentId: 'hidden',
          timestamp: '2026-01-01T00:00:02.000Z',
          customType: 'subagent_supervisor_request',
          content: 'A decision is required',
          display: true,
        }),
      ],
      summary,
    );

    expect(result.items.map((item) => item.id)).toEqual(['completion', 'request']);
    expect(result.items[0]).toMatchObject({
      role: 'custom',
      customType: 'subagent-notify',
      details: { runs: [{ runId: 'run-1', agent: 'Explore', status: 'completed' }] },
    });
  });

  it('projects image blocks from tool results and displayable custom messages', () => {
    const images: ProjectedImage[] = [];
    const result = projectTranscript(
      [
        entry({ type: 'session', version: 3, id: 'session', cwd: '/tmp/project' }),
        entry({
          type: 'message',
          id: 'assistant',
          parentId: null,
          timestamp: '2026-01-01T00:00:00.000Z',
          message: {
            role: 'assistant',
            content: [
              { type: 'text', text: 'Generating an image.' },
              { type: 'toolCall', id: 'call-1', name: 'codemode', arguments: { script: 'x' } },
            ],
            provider: 'openrouter',
            model: 'google/gemini-2.5-flash-image',
            stopReason: 'toolUse',
            timestamp: 1,
          },
        }),
        // codemode's `image()` and image-model tools attach image blocks to their tool result.
        entry({
          type: 'message',
          id: 'result',
          parentId: 'assistant',
          timestamp: '2026-01-01T00:00:01.000Z',
          message: {
            role: 'toolResult',
            toolCallId: 'call-1',
            toolName: 'codemode',
            content: [
              { type: 'text', text: 'Script completed\n[Image saved to /tmp/one.png]' },
              { type: 'image', data: 'AAA', mimeType: 'image/png' },
            ],
            isError: false,
            timestamp: 2,
          },
        }),
        entry({
          type: 'custom_message',
          id: 'custom-image',
          parentId: 'result',
          timestamp: '2026-01-01T00:00:02.000Z',
          customType: 'screenshot-notify',
          content: [{ type: 'image', data: 'BBB', mimeType: 'image/jpeg' }],
          display: true,
        }),
      ],
      summary,
      (image) => images.push(image),
    );

    // The payload carries a reference; the bytes are handed to the image store instead.
    expect(result.items.find((item) => item.type === 'tool')).toMatchObject({
      name: 'codemode',
      result: [
        { type: 'text', text: 'Script completed\n[Image saved to /tmp/one.png]' },
        { type: 'image', imageId: imageIdFor(Buffer.from('AAA', 'base64')), mimeType: 'image/png' },
      ],
    });
    expect(images).toEqual([
      { id: imageIdFor(Buffer.from('AAA', 'base64')), mimeType: 'image/png', data: 'AAA' },
      { id: imageIdFor(Buffer.from('BBB', 'base64')), mimeType: 'image/jpeg', data: 'BBB' },
    ]);
    expect(result.items.find((item) => item.id === 'custom-image')).toMatchObject({
      role: 'custom',
      content: [
        {
          type: 'image',
          imageId: imageIdFor(Buffer.from('BBB', 'base64')),
          mimeType: 'image/jpeg',
        },
      ],
    });
  });

  it('uses only the current branch for transcript and usage', () => {
    const result = projectTranscript(
      [
        entry({ type: 'session', version: 3, id: 'session', cwd: '/tmp/project' }),
        entry({
          type: 'message',
          id: 'root',
          parentId: null,
          timestamp: '2026-01-01T00:00:00.000Z',
          message: { role: 'user', content: 'Root', timestamp: 1 },
        }),
        entry({
          type: 'usage',
          id: 'old',
          parentId: 'root',
          timestamp: '2026-01-01T00:00:01.000Z',
          usage: { totalTokens: 999, cost: { total: 9 } },
        }),
        entry({
          type: 'message',
          id: 'new',
          parentId: 'root',
          timestamp: '2026-01-01T00:00:02.000Z',
          message: { role: 'user', content: 'New branch', timestamp: 2 },
        }),
      ],
      summary,
    );

    expect(result.items.map((item) => item.id)).toEqual(['root', 'new']);
    expect(result.stats.usage.totalTokens).toBe(0);
  });
});

describe('projectContextUsage', () => {
  function assistant(id: string, parentId: string, totalTokens: number): FileEntry {
    return entry({
      type: 'message',
      id,
      parentId,
      timestamp: '2026-01-01T00:00:01.000Z',
      message: {
        role: 'assistant',
        provider: 'openai',
        model: 'gpt-test',
        content: [{ type: 'text', text: 'Done' }],
        usage: { input: totalTokens, output: 0, totalTokens },
        stopReason: 'stop',
        timestamp: 2,
      },
    });
  }

  it('uses the latest response context instead of cumulative session tokens', () => {
    const context = projectContextUsage(
      [
        entry({
          type: 'message',
          id: 'root',
          parentId: null,
          timestamp: '2026-01-01T00:00:00.000Z',
          message: { role: 'user', content: 'Hello', timestamp: 1 },
        }),
        assistant('first', 'root', 40),
        assistant('latest', 'first', 60),
      ],
      200,
    );

    expect(context).toEqual({ tokens: 60, contextWindow: 200, percent: 30 });
  });

  it('marks pre-compaction usage stale until a fresh assistant response', () => {
    const entries = [
      entry({
        type: 'message',
        id: 'root',
        parentId: null,
        timestamp: '2026-01-01T00:00:00.000Z',
        message: { role: 'user', content: 'Hello', timestamp: 1 },
      }),
      assistant('before', 'root', 80),
      entry({
        type: 'compaction',
        id: 'compact',
        parentId: 'before',
        timestamp: '2026-01-01T00:00:02.000Z',
        summary: 'Compacted context',
        firstKeptEntryId: 'before',
        tokensBefore: 80,
      }),
    ];

    expect(projectContextUsage(entries, 200)).toEqual({
      tokens: null,
      contextWindow: 200,
      percent: null,
    });
    expect(projectContextUsage([...entries, assistant('after', 'compact', 25)], 200)).toEqual({
      tokens: 25,
      contextWindow: 200,
      percent: 12.5,
    });
  });
});

function sessionInfo(firstMessage: string, name?: string): SessionInfo {
  return {
    path: '/tmp/session.jsonl',
    id: '12345678-abcd',
    cwd: '/tmp/project',
    ...(name ? { name } : {}),
    created: new Date('2026-01-01T00:00:00.000Z'),
    modified: new Date('2026-01-01T00:00:00.000Z'),
    messageCount: 1,
    firstMessage,
    allMessagesText: firstMessage,
  };
}

describe('default session titles', () => {
  it('removes XML components and their bodies from derived titles', () => {
    const result = toHistorySummary(
      sessionInfo(`<memory_context><instructions>Private setup</instructions></memory_context>
<skill name="grill-me" location="/private/SKILL.md">Call the tool.</skill>
Build a useful mobile interface.`),
    );
    expect(result.name).toBe('Build a useful mobile interface.');
    expect(result.name).not.toContain('grill-me');
    expect(result.name).not.toContain('Private setup');
  });

  it('uses a generic label when the prompt contains only XML', () => {
    const result = toHistorySummary(sessionInfo('<skill name="only">Nothing else</skill>'));
    expect(result.name).toBe('Session 12345678');
    expect(result.name).not.toContain('<');
  });

  it('preserves explicit session names', () => {
    const result = toHistorySummary(
      sessionInfo('<skill name="hidden">body</skill>Prompt', 'Chosen name'),
    );
    expect(result.name).toBe('Chosen name');
  });
});

describe('PiSessionStore history scanning', () => {
  let root: string;
  let sessionsDir: string;

  /** Mirrors Pi's own directory naming so its cwd filter keeps these sessions. */
  function sessionDirFor(cwd: string): string {
    return `--${cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`;
  }

  async function writeSession(cwd: string, id: string, text: string): Promise<string> {
    const directory = join(sessionsDir, sessionDirFor(cwd));
    await mkdir(directory, { recursive: true });
    const path = join(directory, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
    await writeFile(
      path,
      `${JSON.stringify({ type: 'session', version: 3, id, timestamp: '2026-01-01T00:00:00.000Z', cwd })}\n${JSON.stringify(
        {
          type: 'message',
          id: `${id}-m1`,
          parentId: null,
          timestamp: '2026-01-01T00:00:01.000Z',
          message: { role: 'user', content: text, timestamp: 1 },
        },
      )}\n`,
    );
    return path;
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'hurrdurr-store-'));
    sessionsDir = join(root, 'sessions');
    await mkdir(sessionsDir, { recursive: true });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  it('reuses directory summaries until one of its files changes', async () => {
    const first = await writeSession(join(root, 'projects', 'one'), 'a', 'First project');
    await writeSession(join(root, 'projects', 'two'), 'b', 'Second project');
    const listAll = vi.spyOn(SessionManager, 'listAll');
    const store = new PiSessionStore(sessionsDir);

    const initial = await store.listHistory();
    expect(initial.map((item) => item.name).sort()).toEqual(['First project', 'Second project']);
    expect(listAll).toHaveBeenCalledTimes(2);

    // A write anywhere invalidates the assembled result, but an unchanged directory must
    // not be re-parsed: that scan is what made every bootstrap re-read the whole history.
    store.invalidateHistory();
    const cached = await store.listHistory();
    expect(cached).toEqual(initial);
    expect(listAll).toHaveBeenCalledTimes(2);

    // Appending to one session re-reads only that session's directory.
    await writeFile(
      first,
      `${JSON.stringify({ type: 'session_info', id: 'info', parentId: 'a-m1', timestamp: '2026-01-01T00:00:02.000Z', name: 'Renamed project' })}\n`,
      { flag: 'a' },
    );
    store.invalidateHistory();
    const refreshed = await store.listHistory();
    expect(listAll).toHaveBeenCalledTimes(3);
    expect(refreshed.find((item) => item.path === first)?.name).toBe('Renamed project');
  });

  it('shares one read between concurrent requests for the same transcript', async () => {
    const path = await writeSession(join(root, 'projects', 'one'), 'a', 'Shared transcript');
    const store = new PiSessionStore(sessionsDir);
    const summary = (await store.listHistory()).find((item) => item.path === path)!;

    const [first, second] = await Promise.all([
      store.read(path, summary),
      store.read(path, summary),
    ]);

    expect(first).toBe(second);
  });

  it('deletes a conversation, its artifact directory, and the cached history', async () => {
    const path = await writeSession(join(root, 'projects', 'one'), 'delete-me', 'Delete me');
    const artifacts = path.slice(0, -'.jsonl'.length);
    await mkdir(join(artifacts, 'child', 'run-0'), { recursive: true });
    await writeFile(join(artifacts, 'child', 'run-0', 'session.jsonl'), '{}\n');
    const store = new PiSessionStore(sessionsDir);
    expect(await store.listHistory()).toHaveLength(1);

    await store.remove(path);

    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(artifacts)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(store.listHistory()).resolves.toEqual([]);
  });

  it('falls back to the JSONL header id when the history scan misses a file', async () => {
    const path = await writeSession(join(root, 'projects', 'one'), 'header-id', 'Fresh session');
    const store = new PiSessionStore(sessionsDir);
    vi.spyOn(SessionManager, 'listAll').mockResolvedValue([]);

    const summary = await store.summary(path);

    expect(summary.sessionId).toBe('header-id');
  });

  it('refuses to delete a file outside the Pi session root', async () => {
    const outside = join(root, 'outside.jsonl');
    await writeFile(outside, '\n');
    const store = new PiSessionStore(sessionsDir);

    await expect(store.remove(outside)).rejects.toMatchObject({ code: 'invalid_session_path' });
    await expect(stat(outside)).resolves.toBeDefined();
  });
});
