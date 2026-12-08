export interface RefreshSchedulerOptions {
  /** Minimum time between the starts of two runs, in milliseconds. */
  minIntervalMs: number;
  run: () => Promise<void>;
  /** A failed refresh must not throw into a timer callback; report it instead. */
  onError?: (error: unknown) => void;
}

/**
 * Coalesces event-driven refreshes into at most one run per window.
 *
 * A working Pi session appends to its JSONL continuously, and every append wakes the file
 * watcher. Refreshing on each event meant re-reading the session list and the whole
 * transcript several times per second, which is what made the app feel slow. Events that
 * arrive inside the window collapse into a single trailing run, and a run that is still in
 * flight queues exactly one follow-up so the final state is never missed.
 */
export class RefreshScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dueAt = 0;
  private lastRun = 0;
  private running = false;
  private queued = false;

  constructor(private readonly options: RefreshSchedulerOptions) {}

  /** Requests a run, delayed by `delayMs` so a burst of writes can settle first. */
  request(delayMs = 0): void {
    const now = Date.now();
    const dueAt = Math.max(now + delayMs, this.lastRun + this.options.minIntervalMs);
    // A run already scheduled earlier than this request would cover it.
    if (this.timer !== undefined && this.dueAt <= dueAt) return;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.dueAt = dueAt;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, dueAt - now);
  }

  cancel(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.queued = false;
  }

  private async flush(): Promise<void> {
    if (this.running) {
      this.queued = true;
      return;
    }
    this.running = true;
    this.lastRun = Date.now();
    try {
      await this.options.run();
    } catch (error) {
      this.options.onError?.(error);
    } finally {
      this.running = false;
      if (this.queued) {
        this.queued = false;
        this.request();
      }
    }
  }
}
