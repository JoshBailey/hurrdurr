import type { AgentStatus, SessionSummary } from './types';

/**
 * Event name the page listens for when a notification asks to open a session. The
 * service-worker path posts the same payload as a message instead of firing this event,
 * because a worker cannot dispatch DOM events in the page.
 */
export const OPEN_SESSION_EVENT = 'hurrdurr:open-session';

/** Message type the service worker posts to a focused window instead of alerting. */
export const PUSH_MESSAGE_TYPE = 'hurrdurr:push';

export const NOTIFICATION_ICON = '/icons/icon-192.png';
/** Monochrome silhouette Android renders in the status bar instead of the app icon. */
export const NOTIFICATION_BADGE = '/icons/badge-72.png';

/**
 * Announcements only make sense once work has stopped. `unknown` is deliberately absent:
 * it means Hurrdurr could not read a status, not that the turn settled, and reporting it
 * would train the user to ignore alerts.
 */
const SETTLED_MESSAGES: Partial<Record<AgentStatus, string>> = {
  done: 'Finished this turn. Open Hurrdurr to read the response.',
  idle: 'Finished and is idle again.',
  blocked: 'Needs your input before it can continue.',
  error: 'Stopped with an error. Open Hurrdurr to review it.',
};

export interface StatusTransition {
  session: SessionSummary;
  /** Settled status the session arrived at after having been observed working. */
  status: AgentStatus;
}

interface TrackedStatus {
  status: AgentStatus | undefined;
  /** Pi identity of the terminal, so a reused pane can never inherit a stale status. */
  identity: string;
}

function identityOf(session: SessionSummary): string {
  return session.sessionId ?? session.path ?? '';
}

/**
 * Turns successive live-session snapshots into notifications, one per session that
 * leaves a working state. The first snapshot only records a baseline: opening Hurrdurr
 * must not replay everything that finished before the user connected, and a status that
 * was never observed as `working` cannot be a completion.
 *
 * The backend runs this in `status-monitor.ts`; the rules live here so one tested
 * implementation serves the server and any future in-page consumer.
 */
export class SessionStatusTracker {
  private readonly tracked = new Map<string, TrackedStatus>();

  /** Forget every observed status, so the next snapshot only seeds a baseline. */
  reset(): void {
    this.tracked.clear();
  }

  update(sessions: readonly SessionSummary[]): StatusTransition[] {
    const transitions: StatusTransition[] = [];
    const seen = new Set<string>();
    for (const session of sessions) {
      const paneId = session.paneId;
      if (!paneId) continue;
      seen.add(paneId);
      const identity = identityOf(session);
      const previous = this.tracked.get(paneId);
      this.tracked.set(paneId, { status: session.status, identity });
      if (!previous || previous.identity !== identity) continue;
      const status = session.status;
      if (previous.status !== 'working' || !status) continue;
      if (!SETTLED_MESSAGES[status]) continue;
      transitions.push({ session, status });
    }
    // Forget panes that are gone. Their IDs are recycled, and a stale `working` entry
    // would otherwise fire a false completion for the next terminal on that pane.
    for (const paneId of [...this.tracked.keys()]) {
      if (!seen.has(paneId)) this.tracked.delete(paneId);
    }
    return transitions;
  }
}

export interface NotificationVisibility {
  /**
   * The document is hidden or unfocused, so the user is not reading any session right
   * now and even the selected one deserves an alert.
   */
  away: boolean;
  selectedSessionId?: string;
}

/** A session the user is already watching does not need an operating-system alert. */
export function shouldNotify(session: SessionSummary, visibility: NotificationVisibility): boolean {
  return visibility.away || session.id !== visibility.selectedSessionId;
}

export interface SessionNotice {
  sessionId: string;
  title: string;
  body: string;
  /** Stable tag so repeat notices for one session replace instead of stacking. */
  tag: string;
  requireInteraction: boolean;
}

/**
 * The body the service worker displays for a push message. `type` lets the worker reject
 * anything it did not produce, and `data.sessionId` routes a click back to the session.
 */
export interface SessionPushPayload extends SessionNotice {
  type: 'session-status';
}

export function sessionNotice(transition: StatusTransition): SessionNotice | undefined {
  const body = SETTLED_MESSAGES[transition.status];
  if (!body) return undefined;
  return {
    sessionId: transition.session.id,
    title: transition.session.name,
    body,
    tag: `hurrdurr-session-${transition.session.id}`,
    // A blocked session is waiting on the user, so keep its notice until it is read.
    // iOS ignores this flag and dismisses normally, which is an acceptable fallback.
    requireInteraction: transition.status === 'blocked',
  };
}

/** A notice used by the "send a test notification" control; it has no session to open. */
export function testNotice(): SessionNotice {
  return {
    sessionId: '',
    title: 'Hurrdurr',
    body: 'Test notification delivered. Background alerts are working.',
    tag: 'hurrdurr-test',
    requireInteraction: false,
  };
}
