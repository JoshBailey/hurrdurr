import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionSummary } from '../shared/types';
import { api, ApiError, isConnectionError, subscribe } from './api';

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

describe('api.projectCommands', () => {
  it('encodes the project path and parses the command catalog', async () => {
    const commands = [
      {
        name: 'compact',
        source: 'builtin',
        policy: 'confirm',
        description: 'Compact the conversation',
      },
    ];
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ commands }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api.projectCommands('/tmp/my project/a?b')).resolves.toEqual({ commands });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      '/api/projects/commands?path=%2Ftmp%2Fmy%20project%2Fa%3Fb',
    );
  });
});

describe('api.cleanupSessions', () => {
  it('posts the selected paths with confirmation and discard disabled by default', async () => {
    const result = {
      deleted: ['/tmp/old.jsonl'],
      skipped: [
        { path: '/tmp/live.jsonl', code: 'session_active', message: 'Session is still live.' },
      ],
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(result));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api.cleanupSessions(['/tmp/old.jsonl', '/tmp/live.jsonl'])).resolves.toEqual(
      result,
    );
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/sessions/history/cleanup',
      expect.objectContaining({ method: 'POST' }),
    );
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({
      paths: ['/tmp/old.jsonl', '/tmp/live.jsonl'],
      confirm: true,
      discard: false,
    });
  });

  it('forwards discard when retrying unmerged sessions', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ deleted: [], skipped: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await api.cleanupSessions(['/tmp/unmerged.jsonl'], true);

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({
      paths: ['/tmp/unmerged.jsonl'],
      confirm: true,
      discard: true,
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
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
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

  it('reports when the event stream loses and regains its connection', () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const onConnectionChange = vi.fn();
    subscribe(vi.fn(), vi.fn(), onConnectionChange);
    const source = FakeEventSource.instances[0]!;

    source.onerror!();
    expect(onConnectionChange).toHaveBeenLastCalledWith(false);

    source.onopen!();
    expect(onConnectionChange).toHaveBeenLastCalledWith(true);
  });

  it('asks the caller to re-read state whenever the stream opens', () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    const onOpen = vi.fn();
    subscribe(vi.fn(), vi.fn(), vi.fn(), onOpen);
    const source = FakeEventSource.instances[0]!;

    expect(onOpen).not.toHaveBeenCalled();
    source.onopen!();
    // The server's first poll after a connection is silent, so every open — including a
    // reconnect after the page was suspended — must make the client fetch its own state.
    expect(onOpen).toHaveBeenCalledTimes(1);
    source.onopen!();
    expect(onOpen).toHaveBeenCalledTimes(2);
  });
});

describe('connection failures', () => {
  it('names Tailscale instead of surfacing the browser fetch failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    const result = api.bootstrap();
    await expect(result).rejects.toBeInstanceOf(ApiError);
    await expect(result).rejects.toMatchObject({ code: 'server_unreachable', status: 0 });
    await expect(result).rejects.toThrow(/not connected to Tailscale/);
  });

  it('reports a device with no network separately from a tailnet problem', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    const result = api.bootstrap();
    await expect(result).rejects.toMatchObject({ code: 'device_offline' });
    await expect(result).rejects.toThrow(/offline/);
  });

  it('keeps server errors distinct from connection failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { code: 'core_unavailable', message: 'No Core.' } }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );

    const cause = await api.bootstrap().catch((caught: unknown) => caught);
    expect(cause).toMatchObject({ code: 'core_unavailable', status: 503 });
    expect(isConnectionError(cause)).toBe(false);
  });

  it('ends a read that never settles instead of wedging the refresh loop', async () => {
    vi.useFakeTimers();
    try {
      // A reconnecting tailnet can black-hole a request: it neither resolves nor rejects
      // until the socket gives up, which is what a resumed phone cannot wait for.
      vi.stubGlobal(
        'fetch',
        vi.fn(
          (_path: string, init: RequestInit) =>
            new Promise((_resolve, reject) => {
              init.signal?.addEventListener('abort', () =>
                reject(new DOMException('Aborted', 'AbortError')),
              );
            }),
        ),
      );

      const pending = api.bootstrap();
      const assertion = expect(pending).rejects.toMatchObject({ code: 'server_unreachable' });
      await vi.advanceTimersByTimeAsync(20_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('still reports a read the app cancelled as an abort, not a connection failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_path: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
          }),
      ),
    );
    const controller = new AbortController();

    const pending = api.historyDetail('/tmp/session.jsonl', controller.signal);
    controller.abort();

    const cause = await pending.catch((caught: unknown) => caught);
    expect((cause as { name?: string }).name).toBe('AbortError');
    expect(isConnectionError(cause)).toBe(false);
  });
});
