import {
  NOTIFICATION_BADGE,
  NOTIFICATION_ICON,
  OPEN_SESSION_EVENT,
  type SessionNotice,
} from '../shared/notifications';

/**
 * Shows a notice from the page. The service worker displays background pushes itself; it
 * forwards a message instead when a Hurrdurr window is focused, because only the page
 * knows which session is on screen.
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

export function requestOpenSession(sessionId: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_SESSION_EVENT, { detail: { sessionId } }));
}

/**
 * Shows one notice. Returns false when the runtime cannot display notifications at all,
 * which callers treat as "nothing to report" rather than an error: the transcript already
 * carries the same information.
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
    badge: NOTIFICATION_BADGE,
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

/** Payload shape the service worker posts for a focused window. */
export interface ForwardedPushMessage {
  type: string;
  notice?: SessionNotice;
}

export function forwardedNotice(data: unknown): SessionNotice | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const message = data as ForwardedPushMessage;
  const notice = message.notice;
  if (!notice || typeof notice !== 'object') return undefined;
  if (typeof notice.sessionId !== 'string' || typeof notice.title !== 'string') return undefined;
  if (typeof notice.body !== 'string' || typeof notice.tag !== 'string') return undefined;
  return {
    sessionId: notice.sessionId,
    title: notice.title,
    body: notice.body,
    tag: notice.tag,
    requireInteraction: notice.requireInteraction === true,
  };
}
