import { describe, expect, it, vi } from 'vitest';

import type { SessionNotice } from '../shared/notifications';
import {
  deliverSessionNotification,
  forwardedNotice,
  type NotificationEnvironment,
} from './notifications';

const notice: SessionNotice = {
  sessionId: 'live:t1',
  title: 'Alpha',
  body: 'Finished this turn.',
  tag: 'hurrdurr-session-live:t1',
  requireInteraction: false,
};

describe('deliverSessionNotification', () => {
  function environment(overrides: Partial<NotificationEnvironment> = {}) {
    return {
      registration: vi.fn().mockResolvedValue(undefined),
      notify: vi.fn(),
      focus: vi.fn(),
      openSession: vi.fn(),
      ...overrides,
    };
  }

  it('prefers the service-worker registration', async () => {
    const showNotification = vi.fn().mockResolvedValue(undefined);
    const notify = vi.fn();
    const env = environment({
      registration: vi.fn().mockResolvedValue({ showNotification }),
      notify,
    });

    await expect(deliverSessionNotification(notice, env)).resolves.toBe(true);

    expect(showNotification).toHaveBeenCalledWith(
      'Alpha',
      expect.objectContaining({
        body: 'Finished this turn.',
        tag: 'hurrdurr-session-live:t1',
        badge: '/icons/badge-72.png',
        data: { sessionId: 'live:t1' },
      }),
    );
    expect(notify).not.toHaveBeenCalled();
  });

  it('falls back to the page constructor and opens the session on click', async () => {
    const close = vi.fn();
    const notification = { close } as unknown as Notification;
    const notify = vi.fn().mockReturnValue(notification);
    const focus = vi.fn();
    const openSession = vi.fn();
    const registration = vi.fn().mockRejectedValue(new Error('no worker'));
    const env = environment({ registration, notify, focus, openSession });

    await expect(deliverSessionNotification(notice, env)).resolves.toBe(true);

    expect(notification.onclick).toBeTypeOf('function');
    notification.onclick!(new Event('click'));
    expect(close).toHaveBeenCalled();
    expect(focus).toHaveBeenCalled();
    expect(openSession).toHaveBeenCalledWith('live:t1');
  });

  it('falls back when the worker rejects the notice options', async () => {
    const showNotification = vi.fn().mockRejectedValue(new Error('unsupported option'));
    const notify = vi.fn().mockReturnValue({ close: vi.fn() });
    const env = environment({
      registration: vi.fn().mockResolvedValue({ showNotification }),
      notify,
    });

    await expect(deliverSessionNotification(notice, env)).resolves.toBe(true);
    expect(notify).toHaveBeenCalled();
  });

  it('reports nothing when the browser supports neither path', async () => {
    const env = environment({ registration: vi.fn().mockRejectedValue(new Error('none')) });

    await expect(deliverSessionNotification(notice, env)).resolves.toBe(false);
  });
});

describe('forwardedNotice', () => {
  it('accepts the payload the service worker posts', () => {
    expect(forwardedNotice({ type: 'hurrdurr:push', notice })).toEqual(notice);
  });

  it('rejects anything else a worker message might carry', () => {
    expect(forwardedNotice(undefined)).toBeUndefined();
    expect(
      forwardedNotice({ type: 'hurrdurr:open-session', sessionId: 'live:t1' }),
    ).toBeUndefined();
    expect(forwardedNotice({ type: 'hurrdurr:push', notice: { title: 'Alpha' } })).toBeUndefined();
  });

  it('defaults an absent requireInteraction flag to false', () => {
    const { requireInteraction: _ignored, ...rest } = notice;
    expect(forwardedNotice({ type: 'hurrdurr:push', notice: rest })).toMatchObject({
      requireInteraction: false,
    });
  });
});
