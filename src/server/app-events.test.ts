import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ServerEvent } from '../shared/types';
import { buildApp } from './app';
import { loadConfig } from './config';

/**
 * The SSE endpoint hijacks the response, so `app.inject()` cannot observe it: it waits
 * for a response that never ends. These tests use a real listening server and a real
 * `fetch` stream, which is the only way to cover `ready`, `transcript-changed`, and the
 * close-handler cleanup that keeps live updates working.
 */
const fakeHerdr = resolve('test/fixtures/fake-herdr.mjs');
let root: string;
let sessionsDir: string;
let app: FastifyInstance;
let baseUrl: string;
let abort: AbortController;

beforeEach(async () => {
  abort = new AbortController();
  root = await mkdtemp(join(tmpdir(), 'hurrdurr-sse-'));
  sessionsDir = join(root, 'pi', 'sessions');
  await mkdir(join(sessionsDir, '--demo--'), { recursive: true });
  await mkdir(join(root, 'projects', 'demo'), { recursive: true });
  process.env.FAKE_HERDR_NO_SESSIONS = '1';
  app = await buildApp(
    loadConfig({
      HERDR_BIN: fakeHerdr,
      PROJECTS_ROOT: join(root, 'projects'),
      PI_AGENT_DIR: join(root, 'pi'),
      HURRDURR_STATE_DIR: join(root, 'state'),
      PORT: '8787',
    }),
  );
  await app.listen({ port: 0, host: '127.0.0.1' });
  const address = app.server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  abort.abort();
  // Hijacked SSE responses outlive `close()` unless the socket is dropped first.
  app.server.closeAllConnections();
  await app.close();
  delete process.env.FAKE_HERDR_NO_SESSIONS;
  await rm(root, { recursive: true, force: true });
});

interface StreamedEvents {
  events: ServerEvent[];
  raw: string;
}

async function collectEvents(
  stream: ReadableStream<Uint8Array>,
  done: (events: ServerEvent[]) => boolean,
  timeoutMs = 8000,
): Promise<StreamedEvents> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const events: ServerEvent[] = [];
  const deadline = Date.now() + timeoutMs;
  let raw = '';
  let buffer = '';

  try {
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      const chunk = await Promise.race([
        reader.read(),
        new Promise<'timeout'>((resolveTimeout) =>
          setTimeout(() => resolveTimeout('timeout'), remaining),
        ),
      ]);
      if (chunk === 'timeout' || chunk.done) break;
      const text = decoder.decode(chunk.value, { stream: true });
      raw += text;
      buffer += text;
      let boundary = buffer.indexOf('\n\n');
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        for (const line of frame.split('\n')) {
          if (line.startsWith('data: ')) {
            events.push(JSON.parse(line.slice('data: '.length)) as ServerEvent);
          }
        }
        boundary = buffer.indexOf('\n\n');
      }
      if (done(events)) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return { events, raw };
}

describe('GET /api/events', () => {
  it('streams ready and transcript-changed frames for a JSONL append', async () => {
    const response = await fetch(`${baseUrl}/api/events`, { signal: abort.signal });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.body).not.toBeNull();

    const sessionPath = join(sessionsDir, '--demo--', 'live.jsonl');
    await writeFile(
      sessionPath,
      `${JSON.stringify({ type: 'session', version: 3, id: 'live', timestamp: '2026-01-01T00:00:00.000Z', cwd: join(root, 'projects', 'demo') })}\n`,
    );
    // chokidar's ready handshake is not exposed to the app; repeat the append until the
    // watcher has certainly picked the file up rather than sleeping a fixed time.
    const ticker = setInterval(() => {
      void appendFile(sessionPath, `${JSON.stringify({ type: 'noop' })}\n`).catch(() => undefined);
    }, 200);
    const { events } = await collectEvents(response.body!, (seen) =>
      seen.some((event) => event.type === 'transcript-changed'),
    ).finally(() => clearInterval(ticker));

    expect(events[0]).toEqual({ type: 'ready' });
    const changed = events.find((event) => event.type === 'transcript-changed');
    expect(changed).toMatchObject({ path: sessionPath });
  });

  it('keeps the stream open for later clients after one disconnect', async () => {
    const first = new AbortController();
    const firstResponse = await fetch(`${baseUrl}/api/events`, { signal: first.signal });
    await collectEvents(firstResponse.body!, (events) =>
      events.some((event) => event.type === 'ready'),
    );
    first.abort();

    const secondResponse = await fetch(`${baseUrl}/api/events`, { signal: abort.signal });
    const { events } = await collectEvents(secondResponse.body!, (seen) =>
      seen.some((event) => event.type === 'ready'),
    );

    expect(events).toEqual([{ type: 'ready' }]);
  });
});
