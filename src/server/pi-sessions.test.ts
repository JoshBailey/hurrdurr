import type { FileEntry } from '@earendil-works/pi-coding-agent';
import { describe, expect, it } from 'vitest';

import type { SessionSummary, ToolItem } from '../shared/types';
import { projectTranscript } from './pi-sessions';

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
  it('pairs tool calls with results and totals all usage', () => {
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
              { type: 'thinking', thinking: 'not displayed' },
              { type: 'toolCall', id: 'call-1', name: 'edit', arguments: { path: 'a.ts' } },
            ],
            usage: {
              input: 10,
              output: 5,
              cacheRead: 2,
              cacheWrite: 1,
              reasoning: 3,
              totalTokens: 18,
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
    const tool = result.items[2] as ToolItem;
    expect(tool.status).toBe('completed');
    expect(tool.result).toEqual([{ type: 'text', text: 'Done' }]);
    expect(tool.details).toEqual({ diff: '@@ diff' });
    expect(result.items.some((item) => JSON.stringify(item).includes('not displayed'))).toBe(false);
    expect(result.stats).toMatchObject({
      model: 'openai/gpt-test',
      usage: { input: 10, output: 5, totalTokens: 118, cost: 0.3 },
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
