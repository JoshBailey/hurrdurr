import { useCallback, useEffect, useRef, useState } from 'react';

import { PUSH_MESSAGE_TYPE } from '../shared/notifications';
import { api } from './api';
import { deliverSessionNotification, forwardedNotice } from './notifications';
import { dropPushSubscription, ensurePushSubscription } from './push';

export type NotificationState = 'unsupported' | 'default' | 'granted' | 'denied';

export interface NotificationControls {
  state: NotificationState;
  /** User preference, independent of the browser permission. */
  enabled: boolean;
  /** Result of the last enable/disable/test attempt, shown next to the control. */
  message?: string;
  enable: () => Promise<void>;
  disable: () => Promise<void>;
  test: () => Promise<void>;
}

/** Preference only; the browser permission is the other half of the decision. */
const STORAGE_KEY = 'hurrdurr.notifications';
const MESSAGE_TIMEOUT_MS = 8000;

function permissionState(): NotificationState {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission;
}

function storedPreference(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    // Storage can be unavailable in private modes; notifying is the useful default.
    return true;
  }
}

function storePreference(enabled: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // A lost preference is not worth failing the interaction over.
  }
}

function describeFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message.includes('service worker') || message.includes('no active Service Worker')) {
    return 'Background notifications need the installed app. Add Hurrdurr to your Home Screen and try again.';
  }
  return message || 'Could not enable background notifications.';
}

/**
 * Subscribes this device to Web Push and applies notices the service worker forwards
 * while the window is focused.
 *
 * Detection happens on the backend (`src/server/status-monitor.ts`), because a suspended
 * phone runs no page JavaScript at all: that is precisely the case notifications exist
 * for. The page is only responsible for routing the notice that arrives while someone is
 * already looking at Hurrdurr, which is the one decision the worker cannot make.
 */
export function useSessionNotifications(selectedSessionId?: string): NotificationControls {
  const [state, setState] = useState<NotificationState>(permissionState);
  const [enabled, setEnabled] = useState<boolean>(storedPreference);
  const [message, setMessage] = useState<string | undefined>(undefined);
  const stateRef = useRef(state);
  const enabledRef = useRef(enabled);
  const selectedRef = useRef(selectedSessionId);
  const repaired = useRef(false);
  stateRef.current = state;
  enabledRef.current = enabled;
  selectedRef.current = selectedSessionId;

  const register = useCallback(async () => {
    const { publicKey } = await api.push.key();
    const subscription = await ensurePushSubscription(publicKey);
    if (!subscription) {
      throw new Error('Background notifications need the installed app.');
    }
    await api.push.subscribe(subscription);
  }, []);

  // Permission can change outside the app (browser settings, an installed PWA gaining
  // permission), so re-read it whenever the page is brought back into view.
  useEffect(() => {
    if (state === 'unsupported') return;
    const refresh = () => setState(permissionState());
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [state]);

  // Re-register on load: VAPID keys can be regenerated and the server can be rebuilt, and
  // an existing browser subscription is reusable, so this repairs without asking again.
  useEffect(() => {
    if (state !== 'granted' || !enabled || repaired.current) return;
    repaired.current = true;
    register().catch(() => {
      repaired.current = false;
    });
  }, [enabled, register, state]);

  // A focused window gets the notice as a message instead of an operating-system alert,
  // so the page can stay quiet about the session the user is reading right now.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const worker = navigator.serviceWorker;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown } | undefined;
      if (data?.type !== PUSH_MESSAGE_TYPE) return;
      const notice = forwardedNotice(data);
      if (!notice) return;
      if (stateRef.current !== 'granted' || !enabledRef.current) return;
      if (notice.sessionId && notice.sessionId === selectedRef.current) {
        void api.push.event('skipped').catch(() => undefined);
        return;
      }
      void deliverSessionNotification(notice).then((shown) => {
        // The worker reported "forwarded"; this records whether the page could show it.
        void api.push.event(shown ? 'focused-shown' : 'focused-failed').catch(() => undefined);
      });
    };
    worker.addEventListener('message', onMessage);
    return () => worker.removeEventListener('message', onMessage);
  }, []);

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(undefined), MESSAGE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [message]);

  const enable = useCallback(async () => {
    setMessage(undefined);
    let next = permissionState();
    if (next === 'unsupported') {
      setMessage('This browser cannot show notifications.');
      return;
    }
    if (next === 'default') {
      try {
        next = await Notification.requestPermission();
      } catch {
        next = 'denied';
      }
    }
    setState(next);
    if (next !== 'granted') {
      // Keep the preference honest: nothing will be delivered until the user lifts the
      // browser block, and the toggle explains that instead of pretending to be on.
      setEnabled(false);
      if (next === 'denied') {
        setMessage(
          'Notifications are blocked. Allow them for Hurrdurr in your browser settings; on iPhone and iPad, only a Home Screen install can receive them.',
        );
      }
      return;
    }
    try {
      await register();
      setEnabled(true);
      storePreference(true);
      setMessage('Background notifications are on. Send a test to confirm.');
    } catch (error) {
      setEnabled(false);
      setMessage(describeFailure(error));
    }
  }, [register]);

  const disable = useCallback(async () => {
    setEnabled(false);
    storePreference(false);
    setMessage(undefined);
    try {
      const endpoint = await dropPushSubscription();
      if (endpoint) await api.push.unsubscribe(endpoint);
    } catch {
      // The device is unsubscribed locally either way; the server prunes dead endpoints
      // when it next tries to deliver to them.
    }
  }, []);

  const test = useCallback(async () => {
    setMessage(undefined);
    try {
      const result = await api.push.test();
      if (result.delivered === 0) {
        setMessage('No device is subscribed yet. Turn notifications on first.');
        return;
      }
      setMessage(
        'Test notification sent. If it did not appear, check Chrome notification settings for Hurrdurr and its battery optimisation exemption.',
      );
    } catch (error) {
      setMessage(describeFailure(error));
    }
  }, []);

  return { state, enabled, message, enable, disable, test };
}
