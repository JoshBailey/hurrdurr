import { SessionStatusTracker, sessionNotice, type SessionNotice } from '../shared/notifications';
import type { SessionSummary } from '../shared/types';

/** Herdr Core already refreshes on roughly this cadence; matching it avoids extra lag. */
export const STATUS_POLL_INTERVAL_MS = 2000;

export interface NoticeSink {
  send(notice: SessionNotice): Promise<unknown>;
  hasSubscriptions(): boolean;
}

export interface MonitorLog {
  warn: (details: unknown, message: string) => void;
}

/**
 * Watches live Pi sessions and pushes a notice when one stops working.
 *
 * This runs on the backend, not in the page, because a suspended mobile app observes
 * nothing: it is exactly the case the user needs alerts for. Polling only happens while
 * at least one device is subscribed, and skipping it leaves the tracker empty, so the
 * first snapshot after a subscription is only ever a baseline and never replays history.
 *
 * The cheap live revision is read first and full sessions (which read Pi history) only
 * when that revision moved, so an idle backend costs one Herdr Core snapshot per tick.
 */
export class StatusMonitor {
  private readonly tracker = new SessionStatusTracker();
  private timer: NodeJS.Timeout | undefined;
  private polling = false;
  /** Last revision seen with a subscriber present; `undefined` forces a fresh baseline. */
  private lastRevision: string | undefined;
  /** Herdr being down must not fill the log at poll frequency. */
  private failing = false;

  constructor(
    private readonly readRevision: () => Promise<string>,
    private readonly readSessions: () => Promise<readonly SessionSummary[]>,
    private readonly sink: NoticeSink,
    private readonly log: MonitorLog,
    private readonly intervalMs = STATUS_POLL_INTERVAL_MS,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.poll(), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async poll(): Promise<SessionNotice[]> {
    if (this.polling) return [];
    if (!this.sink.hasSubscriptions()) {
      // No audience: forget the observed baseline so a later subscriber only ever sees
      // work that starts after they enabled notifications, not days-old completions.
      this.lastRevision = undefined;
      this.tracker.reset();
      return [];
    }
    this.polling = true;
    try {
      const revision = await this.readRevision();
      if (revision === this.lastRevision) return [];
      this.lastRevision = revision;
      const sessions = await this.readSessions();
      this.failing = false;
      const notices = this.tracker
        .update(sessions)
        .map(sessionNotice)
        .filter((notice): notice is SessionNotice => notice !== undefined);
      if (notices.length === 0) return [];
      const results = await Promise.allSettled(notices.map((notice) => this.sink.send(notice)));
      for (const result of results) {
        if (result.status === 'rejected') {
          this.log.warn({ err: result.reason }, 'Push notification delivery failed');
        }
      }
      return notices;
    } catch (error) {
      // Retry with a clean slate: a revision read that failed must not make the next
      // successful one look unchanged.
      this.lastRevision = undefined;
      // The next tick retries; only the first failure of a streak is worth reporting.
      if (!this.failing) this.log.warn({ err: error }, 'Could not read live session status');
      this.failing = true;
      return [];
    } finally {
      this.polling = false;
    }
  }
}
