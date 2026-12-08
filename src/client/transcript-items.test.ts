import { describe, expect, it } from 'vitest';

import type { SessionDetail, ToolItem, TranscriptItem } from '../shared/types';
import { withStableItems } from './transcript-items';

function tool(id: string, status: ToolItem['status'] = 'completed'): ToolItem {
  return {
    id,
    type: 'tool',
    callId: id,
    name: 'read',
    arguments: { path: 'a.ts' },
    timestamp: 1,
    status,
  };
}

function detail(items: TranscriptItem[]): SessionDetail {
  return {
    summary: {
      id: 'live:pane',
      kind: 'live',
      paneId: 'pane',
      name: 'Session',
      cwd: '/tmp/project',
      preview: '',
      messageCount: items.length,
      modified: '2026-01-01T00:00:00.000Z',
    },
    items,
    stats: {
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        reasoning: 0,
        totalTokens: 0,
        cost: 0,
      },
    },
  };
}

describe('withStableItems', () => {
  it('keeps the previous item and array references when nothing changed', () => {
    const previous = detail([tool('a'), tool('b')]);
    const next = detail([tool('a'), tool('b')]);

    const merged = withStableItems(previous, next);

    expect(merged.items).toBe(previous.items);
    expect(merged.items[0]).toBe(previous.items[0]);
  });

  it('replaces only the item that changed', () => {
    const previous = detail([tool('a'), tool('b')]);
    const next = detail([tool('a'), tool('b', 'running')]);

    const merged = withStableItems(previous, next);

    expect(merged.items).not.toBe(previous.items);
    expect(merged.items[0]).toBe(previous.items[0]);
    expect(merged.items[1]).not.toBe(previous.items[1]);
    expect((merged.items[1] as ToolItem).status).toBe('running');
  });

  it('keeps the shared prefix when a transcript grows', () => {
    const previous = detail([tool('a')]);
    const next = detail([tool('a'), tool('b')]);

    const merged = withStableItems(previous, next);

    expect(merged.items[0]).toBe(previous.items[0]);
    expect(merged.items).toHaveLength(2);
  });

  it('never reuses items across sessions', () => {
    const previous = detail([tool('a')]);
    const next = { ...detail([tool('a')]), summary: { ...detail([]).summary, id: 'live:other' } };

    expect(withStableItems(previous, next)).toBe(next);
  });
});
