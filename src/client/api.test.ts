import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionSummary } from '../shared/types';
import { api, ApiError, subscribe } from './api';

const session: SessionSummary = {
  id: 'live:t99',
  kind: 'live',
  paneId: 't99',
  path: '/tmp/session.jsonl',
  name: 'Test session',
  cwd: '/tmp/project',
  preview: '',
  messageCount: 0,
  modified: '2026-01-01T00:00:00.000Z',
};

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeEventSource.instances = [];
});

describe('api.prompt', () => {
  it('posts attachments with the session identity and message', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const attachments = [{ name: 'notes.txt', mimeType: 'text/plain', data: 'aGVsbG8=' }];

    await api.prompt(session, 'Read this file', attachments);

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/live/t99/prompt',
      expect.objectContaining({ method: 'POST' }),
    );
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({
      text: 'Read this file',
      attachments,
      expectedPath: session.path,
    });
  });

  it('omits the attachment field for text-only prompts', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    await api.prompt(session, 'Text only');

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({
      text: 'Text only',
      expectedPath: session.path,
    });
  });
});

describe('api.sessionDiff', () => {
  it('rejects the legacy response instead of letting the diff panel crash', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          patch: 'diff --git a/old.ts b/old.ts',
          truncated: false,
          source: 'working-tree',
        }),
      ),
    );

    const result = api.sessionDiff(session);
    await expect(result).rejects.toBeInstanceOf(ApiError);
    await expect(result).rejects.toMatchObject({
      code: 'incompatible_diff_response',
      status: 502,
    });
  });

  it('accepts a valid managed-workspace diff', async () => {
    const diff = {
      patch: '',
      truncated: false,
      workspace: {
        projectPath: '/tmp/project',
        worktreePath: '/tmp/state/worktrees/test',
        branch: 'hurrdurr/session-test',
        archived: false,
      },
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(diff)));

    await expect(api.sessionDiff(session)).resolves.toEqual(diff);
  });
});

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onmessage: ((message: { data: string }) => void) | null = null;
  close = vi.fn();

  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
}

describe('subscribe', () => {
  it('dispatches session and transcript events from the event stream', () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const onSessionsChanged = vi.fn();
    const onTranscriptChanged = vi.fn();

    const unsubscribe = subscribe(onSessionsChanged, onTranscriptChanged);
    const source = FakeEventSource.instances[0]!;
    expect(source.url).toBe('/api/events');

    source.onmessage!({ data: '{"type":"sessions-changed"}' });
    source.onmessage!({ data: '{"type":"transcript-changed","path":"/sessions/a.jsonl"}' });

    expect(onSessionsChanged).toHaveBeenCalledTimes(1);
    expect(onTranscriptChanged).toHaveBeenCalledWith('/sessions/a.jsonl');

    unsubscribe();
    expect(source.close).toHaveBeenCalledTimes(1);
  });

  it('ignores a malformed frame and keeps delivering later events', () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const onSessionsChanged = vi.fn();
    subscribe(onSessionsChanged, vi.fn());
    const source = FakeEventSource.instances[0]!;

    expect(() => source.onmessage!({ data: 'not json at all' })).not.toThrow();
    expect(onSessionsChanged).not.toHaveBeenCalled();

    source.onmessage!({ data: '{"type":"sessions-changed"}' });
    expect(onSessionsChanged).toHaveBeenCalledTimes(1);
  });
});
