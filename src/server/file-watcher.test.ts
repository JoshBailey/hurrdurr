import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { FSWatcher } from 'chokidar';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SessionFileWatcher } from './file-watcher';

let sessionsDir = '';

beforeAll(async () => {
  sessionsDir = await mkdtemp(join(tmpdir(), 'hurrdurr-watch-test-'));
});

afterAll(async () => {
  await rm(sessionsDir, { recursive: true, force: true });
});

function chokidarWatcher(watcher: SessionFileWatcher): FSWatcher {
  return (watcher as unknown as { watcher: FSWatcher }).watcher;
}

describe('SessionFileWatcher error reporting', () => {
  it('survives a watcher error with no listener attached', async () => {
    const watcher = new SessionFileWatcher();
    await watcher.start(sessionsDir);

    try {
      // A reserved `'error'` emission with no listener throws synchronously and takes
      // the service down; a watcher failure must stay non-fatal.
      expect(() =>
        chokidarWatcher(watcher).emit('error', new Error('inotify limit reached')),
      ).not.toThrow();
    } finally {
      // A live chokidar handle can hang the test run if the assertion above fails.
      await watcher.close();
    }
  });

  it('forwards watcher failures to watch-error listeners for logging', async () => {
    const watcher = new SessionFileWatcher();
    const received: unknown[] = [];
    watcher.on('watch-error', (error: unknown) => received.push(error));
    await watcher.start(sessionsDir);

    try {
      const failure = new Error('sessions directory removed');
      chokidarWatcher(watcher).emit('error', failure);

      expect(received).toEqual([failure]);
    } finally {
      await watcher.close();
    }
  });
});
