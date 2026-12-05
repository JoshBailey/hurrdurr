// @vitest-environment jsdom

import { renderHook, waitFor } from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  deliver: vi.fn().mockResolvedValue(true),
  ensurePushSubscription: vi.fn(),
  dropPushSubscription: vi.fn(),
  key: vi.fn(),
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
  test: vi.fn(),
  event: vi.fn(),
}));

vi.mock('./notifications', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./notifications')>();
  return { ...actual, deliverSessionNotification: mocks.deliver };
});

vi.mock('./push', () => ({
  ensurePushSubscription: mocks.ensurePushSubscription,
  dropPushSubscription: mocks.dropPushSubscription,
}));

vi.mock('./api', () => ({
  api: {
    push: {
      key: mocks.key,
      subscribe: mocks.subscribe,
      unsubscribe: mocks.unsubscribe,
      test: mocks.test,
      event: mocks.event,
    },
  },
}));

import type { NotificationControls } from './useNotifications';
import { useSessionNotifications } from './useNotifications';

// `renderHook` awaits act() itself, but React only suppresses its warning when the
// environment announces that it supports act.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const subscription = {
  endpoint: 'https://push.example/abc',
  keys: { p256dh: 'p256dh-key', auth: 'auth-key' },
};

const requestPermission = vi.fn();

function stubNotification(permission: NotificationPermission): void {
  vi.stubGlobal('Notification', { permission, requestPermission });
}

function renderNotifications(selected?: string) {
  return renderHook(({ current }: { current?: string }) => useSessionNotifications(current), {
    initialProps: { current: selected },
  });
}

async function enable(controls: () => NotificationControls): Promise<void> {
  await act(() => controls().enable());
}

beforeEach(() => {
  window.localStorage.clear();
  mocks.deliver.mockClear();
  mocks.ensurePushSubscription.mockReset().mockResolvedValue(subscription);
  mocks.dropPushSubscription.mockReset().mockResolvedValue(subscription.endpoint);
  mocks.key.mockReset().mockResolvedValue({ publicKey: 'vapid-public-key' });
  mocks.subscribe.mockReset().mockResolvedValue({ id: 'subscription-1' });
  mocks.unsubscribe.mockReset().mockResolvedValue({ removed: true });
  mocks.test.mockReset().mockResolvedValue({ delivered: 1, pruned: 0, failed: 0 });
  mocks.event.mockReset().mockResolvedValue({ ok: true });
  requestPermission.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useSessionNotifications', () => {
  it('reports no support when the browser has no Notification API', () => {
    vi.stubGlobal('Notification', undefined);
    const { result } = renderNotifications();

    expect(result.current.state).toBe('unsupported');
  });

  it('requests permission from the enable gesture and registers the device', async () => {
    stubNotification('default');
    requestPermission.mockResolvedValue('granted');
    const { result } = renderNotifications();

    expect(result.current.state).toBe('default');
    await enable(() => result.current);

    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(mocks.key).toHaveBeenCalled();
    expect(mocks.subscribe).toHaveBeenCalledWith(subscription);
    expect(result.current.state).toBe('granted');
    expect(result.current.enabled).toBe(true);
    expect(window.localStorage.getItem('hurrdurr.notifications')).toBe('on');
  });

  it('stays off and explains when the user denies permission', async () => {
    stubNotification('default');
    requestPermission.mockResolvedValue('denied');
    const { result } = renderNotifications();

    await enable(() => result.current);

    expect(result.current.state).toBe('denied');
    expect(result.current.enabled).toBe(false);
    expect(result.current.message).toContain('blocked');
    expect(mocks.subscribe).not.toHaveBeenCalled();
  });

  it('reports a device that cannot subscribe without pretending notifications are on', async () => {
    stubNotification('granted');
    mocks.ensurePushSubscription.mockResolvedValue(undefined);
    const { result } = renderNotifications();

    await enable(() => result.current);

    expect(result.current.enabled).toBe(false);
    expect(result.current.message).toContain('installed app');
  });

  it('restores a muted preference from storage', () => {
    stubNotification('granted');
    window.localStorage.setItem('hurrdurr.notifications', 'off');

    const { result } = renderNotifications();

    expect(result.current.enabled).toBe(false);
  });

  it('re-registers an existing subscription on load instead of asking again', async () => {
    stubNotification('granted');
    renderNotifications();

    await waitFor(() => expect(mocks.subscribe).toHaveBeenCalledWith(subscription));
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it('unsubscribes locally and on the server when turned off', async () => {
    stubNotification('granted');
    const { result } = renderNotifications();

    await act(() => result.current.disable());

    expect(result.current.enabled).toBe(false);
    expect(window.localStorage.getItem('hurrdurr.notifications')).toBe('off');
    expect(mocks.dropPushSubscription).toHaveBeenCalledTimes(1);
    expect(mocks.unsubscribe).toHaveBeenCalledWith(subscription.endpoint);
  });

  it('sends a test notification and reports the outcome', async () => {
    stubNotification('granted');
    const { result } = renderNotifications();

    await act(() => result.current.test());

    expect(mocks.test).toHaveBeenCalledTimes(1);
    expect(result.current.message).toContain('Test notification sent');
  });

  it('explains an empty device list instead of claiming a test was delivered', async () => {
    stubNotification('granted');
    mocks.test.mockResolvedValue({ delivered: 0, pruned: 0, failed: 0 });
    const { result } = renderNotifications();

    await act(() => result.current.test());

    expect(result.current.message).toContain('No device is subscribed');
  });
});

describe('notices forwarded by a focused window', () => {
  function stubServiceWorker(): EventTarget {
    const worker = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
    return worker;
  }

  function notice(sessionId: string) {
    return {
      sessionId,
      title: 'Alpha',
      body: 'Finished this turn.',
      tag: `hurrdurr-session-${sessionId}`,
      requireInteraction: false,
    };
  }

  async function forward(worker: EventTarget, payload: unknown): Promise<void> {
    await act(async () => {
      worker.dispatchEvent(new MessageEvent('message', { data: payload }));
    });
  }

  afterEach(() => {
    delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
  });

  it('raises a notice for a session the user is not reading', async () => {
    stubNotification('granted');
    const worker = stubServiceWorker();
    renderNotifications('live:other');

    await forward(worker, { type: 'hurrdurr:push', notice: notice('live:t1') });

    await waitFor(() => expect(mocks.deliver).toHaveBeenCalledTimes(1));
    expect(mocks.deliver).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'live:t1' }));
    // Diagnosing a silent phone needs to know whether the page could display it.
    await waitFor(() => expect(mocks.event).toHaveBeenCalledWith('focused-shown'));
  });

  it('stays quiet for the session on screen', async () => {
    stubNotification('granted');
    const worker = stubServiceWorker();
    renderNotifications('live:t1');

    await forward(worker, { type: 'hurrdurr:push', notice: notice('live:t1') });

    expect(mocks.deliver).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.event).toHaveBeenCalledWith('skipped'));
  });

  it('ignores notices while the user has muted them', async () => {
    stubNotification('granted');
    window.localStorage.setItem('hurrdurr.notifications', 'off');
    const worker = stubServiceWorker();
    renderNotifications('live:other');

    await forward(worker, { type: 'hurrdurr:push', notice: notice('live:t1') });

    expect(mocks.deliver).not.toHaveBeenCalled();
  });

  it('ignores worker messages that are not push notices', async () => {
    stubNotification('granted');
    const worker = stubServiceWorker();
    renderNotifications('live:other');

    await forward(worker, { type: 'hurrdurr:open-session', sessionId: 'live:t1' });

    expect(mocks.deliver).not.toHaveBeenCalled();
  });
});
