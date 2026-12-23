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

const BACKGROUND_FINISHED_SENTENCE = 'Background subagents finished.';

export interface StatusTransition {
  session: SessionSummary;
  /**
   * Settled status the top-level session arrived at after having been observed working.
   * Always present: a transition is only emitted once the top level has settled and no
   * detached subagents remain active.
   */
  status: AgentStatus;
  /** Detached subagent work dropped from an active count to zero in this snapshot. */
  backgroundFinished?: boolean;
}

interface TrackedStatus {
  status: AgentStatus | undefined;
  /** Pi identity of the terminal, so a reused pane can never inherit a stale status. */
  identity: string;
  /** Detached subagent run count for that identity. */
  asyncActive: number;
  /**
   * The top level settled while detached subagents were still active, so its notice is
   * deferred until the active count returns to zero. Latched when a working-to-settled
   * transition is observed with runs active; cleared when the top level returns to
   * `working` (a new turn supersedes the settlement) or when the notice fires.
   */
  settledWhileBusy: boolean;
}

function identityOf(session: SessionSummary): string {
  return session.sessionId ?? session.path ?? '';
}

function asyncActiveOf(session: SessionSummary): number {
  return Math.max(0, session.asyncRuns?.active ?? 0);
}

/** The settled status in this snapshot, if the top level has stopped working. */
function settledStatusOf(session: SessionSummary): AgentStatus | undefined {
  const status = session.status;
  return status && SETTLED_MESSAGES[status] ? status : undefined;
}

/**
 * Turns successive live-session snapshots into notifications. A notice fires only when
 * both halves of the work are done in the same snapshot: the top-level agent has
 * finished its turn (an observed `working` session now in a settled state) and every
 * detached subagent has finished (`asyncRuns.active` is zero). Detached runs finishing
 * while the top level is still working never notify on their own, and a top level that
 * settles while runs are active has its notice deferred until the active count reaches
 * zero while it remains settled. The first snapshot only records a baseline: opening
 * Hurrdurr must not replay everything that finished before the user connected, and a
 * status that was never observed as `working` cannot be a completion.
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
      const asyncActive = asyncActiveOf(session);
      const previous = this.tracked.get(paneId);
      if (!previous || previous.identity !== identity) {
        // First sighting (or a recycled pane): seed a baseline only. In particular a
        // session first seen already settled with runs active has no deferred notice
        // latched, so its runs draining later cannot replay a completion.
        this.tracked.set(paneId, {
          status: session.status,
          identity,
          asyncActive,
          settledWhileBusy: false,
        });
        continue;
      }
      const settled = settledStatusOf(session);
      const justSettled = previous.status === 'working' && settled !== undefined;
      let settledWhileBusy = previous.settledWhileBusy;
      if (session.status === 'working') {
        // A new top-level turn supersedes any settlement deferred from the last one;
        // that turn settles (and notifies) on its own terms.
        settledWhileBusy = false;
      } else if (justSettled && asyncActive > 0) {
        settledWhileBusy = true;
      }
      const backgroundFinished = previous.asyncActive > 0 && asyncActive === 0;
      const notify =
        settled !== undefined && asyncActive === 0 && (justSettled || settledWhileBusy);
      this.tracked.set(paneId, {
        status: session.status,
        identity,
        asyncActive,
        settledWhileBusy: notify ? false : settledWhileBusy,
      });
      if (!notify) continue;
      transitions.push({
        session,
        status: settled,
        ...(backgroundFinished ? { backgroundFinished } : {}),
      });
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
  const settledBody = SETTLED_MESSAGES[transition.status];
  if (!settledBody) return undefined;
  const body = transition.backgroundFinished
    ? `${settledBody} ${BACKGROUND_FINISHED_SENTENCE}`
    : settledBody;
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

/** Payload for the operator-only `POST /api/push/test`; it has no session to open. */
export function testNotice(): SessionNotice {
  return {
    sessionId: '',
    title: 'Hurrdurr',
    body: 'Test notification delivered. Background alerts are working.',
    tag: 'hurrdurr-test',
    requireInteraction: false,
  };
}
