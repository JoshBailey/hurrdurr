import { EventEmitter } from 'node:events';

import { watch, type FSWatcher } from 'chokidar';

export class SessionFileWatcher extends EventEmitter {
  private watcher?: FSWatcher;
  private readonly timers = new Map<string, NodeJS.Timeout>();

  start(sessionsDir: string): void {
    if (this.watcher) return;
    this.watcher = watch(sessionsDir, {
      ignoreInitial: true,
      depth: 2,
      awaitWriteFinish: { stabilityThreshold: 100, pollInterval: 25 },
    });
    this.watcher.on('all', (_event, path) => {
      if (!path.endsWith('.jsonl')) return;
      clearTimeout(this.timers.get(path));
      this.timers.set(
        path,
        setTimeout(() => {
          this.timers.delete(path);
          this.emit('changed', path);
        }, 100),
      );
    });
    // `'error'` is a reserved EventEmitter event name: emitting it with no listener
    // throws. A watcher failure (inotify limit, removed sessions directory) must not
    // take the whole service down, so report it under a non-reserved name that is safe
    // when unobserved.
    this.watcher.on('error', (error) => this.emit('watch-error', error));
  }

  async close(): Promise<void> {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    await this.watcher?.close();
    this.watcher = undefined;
  }
}
