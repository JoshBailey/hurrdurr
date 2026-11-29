import { useCallback, useEffect, useRef, useState } from 'react';

import type { SessionSummary } from '../shared/types';
import {
  deliverSessionNotification,
  SessionStatusTracker,
  sessionNotice,
  shouldNotify,
} from './notifications';

export type NotificationState = 'unsupported' | 'default' | 'granted' | 'denied';

export interface NotificationControls {
  state: NotificationState;
  /** User preference, independent of the browser permission. */
  enabled: boolean;
  enable: () => Promise<void>;
  disable: () => void;
}

/** Preference only; the browser permission is the other half of the decision. */
const STORAGE_KEY = 'hurrdurr.notifications';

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

/**
 * Notifies when a live session stops working while the user is not looking at it.
 *
 * The backend polls Herdr Core every couple of seconds and tells the page when live
 * status changes, so this hook only compares successive `liveSessions` snapshots. It
 * runs in the page: notifications therefore require Hurrdurr to be open somewhere, and
 * a fully suspended mobile PWA cannot deliver them.
 */
export function useSessionNotifications(
  liveSessions: readonly SessionSummary[],
  selectedSessionId?: string,
): NotificationControls {
  const [state, setState] = useState<NotificationState>(permissionState);
  const [enabled, setEnabled] = useState<boolean>(storedPreference);
  const tracker = useRef<SessionStatusTracker>(new SessionStatusTracker());
  // The transition effect only depends on the session list; read the rest through refs so
  // toggling a control cannot replay or reorder pending transitions.
  const stateRef = useRef(state);
  const enabledRef = useRef(enabled);
  const selectedRef = useRef(selectedSessionId);
  stateRef.current = state;
  enabledRef.current = enabled;
  selectedRef.current = selectedSessionId;

  useEffect(() => {
    // Transitions are consumed whether or not notifications are on, so enabling later
    // never replays alerts for work that finished while muted.
    const transitions = tracker.current.update(liveSessions);
    if (stateRef.current !== 'granted' || !enabledRef.current) return;
    // A visible but unfocused window means the user is working somewhere else, so the
    // selected session's completion is still worth an alert.
    const away = document.visibilityState === 'hidden' || !document.hasFocus();
    for (const transition of transitions) {
      if (!shouldNotify(transition.session, { away, selectedSessionId: selectedRef.current })) {
        continue;
      }
      const notice = sessionNotice(transition);
      if (notice) void deliverSessionNotification(notice);
    }
  }, [liveSessions]);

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

  const enable = useCallback(async () => {
    let next = permissionState();
    if (next === 'default') {
      try {
        next = await Notification.requestPermission();
      } catch {
        next = 'denied';
      }
    }
    setState(next);
    if (next === 'granted') {
      setEnabled(true);
      storePreference(true);
    } else if (next === 'denied') {
      // Keep the preference honest: nothing will be delivered until the user lifts the
      // browser block, and the toggle explains that instead of pretending to be on.
      setEnabled(false);
    }
  }, []);

  const disable = useCallback(() => {
    setEnabled(false);
    storePreference(false);
  }, []);

  return { state, enabled, enable, disable };
}
