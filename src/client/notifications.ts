import type { AgentStatus, SessionSummary } from '../shared/types';

/**
 * Event name the page listens for when a notification asks to open a session. The
 * service-worker path posts the same payload as a message instead of firing this event,
 * because a worker cannot dispatch DOM events in the page.
 */
export const OPEN_SESSION_EVENT = 'hurrdurr:open-session';

export const NOTIFICATION_ICON = '/icons/icon-192.png';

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
 */
export class SessionStatusTracker {
  private readonly tracked = new Map<string, TrackedStatus>();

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

export function sessionNotice(transition: StatusTransition): SessionNotice | undefined {
  const body = SETTLED_MESSAGES[transition.status];
  if (!body) return undefined;
  return {
    sessionId: transition.session.id,
    title: transition.session.name,
    body,
    tag: `hurrdurr-session-${transition.session.id}`,
    // A blocked session is waiting on the user, so keep its notice until it is read.
    requireInteraction: transition.status === 'blocked',
  };
}

export function requestOpenSession(sessionId: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_SESSION_EVENT, { detail: { sessionId } }));
}

/**
 * Delivery seams. The service worker registration is preferred because installed PWAs
 * and mobile browsers only display notifications through it; the `Notification`
 * constructor is the fallback for browsers that have no active registration yet.
 */
export interface NotificationEnvironment {
  registration: () => Promise<Pick<ServiceWorkerRegistration, 'showNotification'> | undefined>;
  notify: (title: string, options: NotificationOptions) => Notification | undefined;
  focus: () => void;
  openSession: (sessionId: string) => void;
}

function browserEnvironment(): NotificationEnvironment {
  return {
    registration: async () => {
      if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return undefined;
      return (await navigator.serviceWorker.getRegistration()) ?? undefined;
    },
    notify: (title, options) => {
      if (typeof Notification === 'undefined') return undefined;
      try {
        return new Notification(title, options);
      } catch {
        // Safari throws for construction outside a service worker or without permission.
        return undefined;
      }
    },
    focus: () => window.focus(),
    openSession: requestOpenSession,
  };
}

/**
 * Shows one notice. Returns false when the runtime cannot display notifications at all,
 * which callers treat as "nothing to report" rather than an error: notification support
 * is optional and the transcript already carries the same information.
 */
export async function deliverSessionNotification(
  notice: SessionNotice,
  environment: Partial<NotificationEnvironment> = {},
): Promise<boolean> {
  const env = { ...browserEnvironment(), ...environment };
  const options: NotificationOptions = {
    body: notice.body,
    tag: notice.tag,
    icon: NOTIFICATION_ICON,
    badge: NOTIFICATION_ICON,
    // The worker reads this to focus or open Hurrdurr on the right session.
    data: { sessionId: notice.sessionId },
    requireInteraction: notice.requireInteraction,
  };

  let registration: Pick<ServiceWorkerRegistration, 'showNotification'> | undefined;
  try {
    registration = await env.registration();
  } catch {
    registration = undefined;
  }
  if (registration) {
    try {
      await registration.showNotification(notice.title, options);
      return true;
    } catch {
      // Some browsers reject individual options; fall through to the page constructor.
    }
  }

  const notification = env.notify(notice.title, options);
  if (!notification) return false;
  notification.onclick = () => {
    notification.close();
    env.focus();
    env.openSession(notice.sessionId);
  };
  return true;
}
