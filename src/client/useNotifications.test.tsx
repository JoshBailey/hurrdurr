// @vitest-environment jsdom

import { renderHook, waitFor } from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentStatus, SessionSummary } from '../shared/types';

const deliver = vi.hoisted(() => vi.fn().mockResolvedValue(true));

// Keep the real tracker, notice text, and visibility rule under test; stub delivery only.
vi.mock('./notifications', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./notifications')>();
  return { ...actual, deliverSessionNotification: deliver };
});

import { useSessionNotifications } from './useNotifications';

// `renderHook` awaits act() itself, but React only suppresses its warning when the
// environment announces that it supports act.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function session(status: AgentStatus, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 'live:t1',
    kind: 'live',
    paneId: 't1',
    path: '/tmp/one.jsonl',
    sessionId: 'session-one',
    name: 'Alpha',
    cwd: '/tmp/alpha',
    preview: '',
    messageCount: 1,
    modified: '2026-01-01T00:00:00.000Z',
    status,
    ...overrides,
  };
}

const requestPermission = vi.fn();

function stubNotification(permission: NotificationPermission): void {
  vi.stubGlobal('Notification', { permission, requestPermission });
}

function renderNotifications(sessions: SessionSummary[], selected?: string) {
  return renderHook(
    ({ live, current }: { live: SessionSummary[]; current?: string }) =>
      useSessionNotifications(live, current),
    { initialProps: { live: sessions, current: selected } },
  );
}

beforeEach(() => {
  window.localStorage.clear();
  deliver.mockClear();
  requestPermission.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('useSessionNotifications', () => {
  it('reports no support when the browser has no Notification API', () => {
    vi.stubGlobal('Notification', undefined);
    const { result } = renderNotifications([session('idle')]);

    expect(result.current.state).toBe('unsupported');
  });

  it('requests permission from the enable gesture and remembers the choice', async () => {
    stubNotification('default');
    requestPermission.mockResolvedValue('granted');
    const { result } = renderNotifications([session('idle')]);

    expect(result.current.state).toBe('default');
    await act(() => result.current.enable());

    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(result.current.state).toBe('granted');
    expect(result.current.enabled).toBe(true);
    expect(window.localStorage.getItem('hurrdurr.notifications')).toBe('on');
  });

  it('stays off when the user denies permission', async () => {
    stubNotification('default');
    requestPermission.mockResolvedValue('denied');
    const { result } = renderNotifications([session('idle')]);

    await act(() => result.current.enable());

    expect(result.current.state).toBe('denied');
    expect(result.current.enabled).toBe(false);
  });

  it('restores a muted preference from storage', () => {
    stubNotification('granted');
    window.localStorage.setItem('hurrdurr.notifications', 'off');

    const { result } = renderNotifications([session('idle')]);

    expect(result.current.enabled).toBe(false);
  });

  it('notifies when a background session stops working', async () => {
    stubNotification('granted');
    const { rerender } = renderNotifications([session('idle')], 'live:other');

    rerender({ live: [session('working')], current: 'live:other' });
    rerender({ live: [session('done')], current: 'live:other' });

    await waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
    expect(deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'live:t1',
        title: 'Alpha',
        body: 'Finished this turn. Open Hurrdurr to read the response.',
      }),
    );
  });

  it('stays quiet for the session on screen', async () => {
    stubNotification('granted');
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const { rerender } = renderNotifications([session('working')], 'live:t1');

    rerender({ live: [session('blocked')], current: 'live:t1' });

    await waitFor(() => expect(deliver).not.toHaveBeenCalled());
    focus.mockRestore();
  });

  it('notifies for the selected session when the window is unfocused', async () => {
    stubNotification('granted');
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const { rerender } = renderNotifications([session('working')], 'live:t1');

    rerender({ live: [session('done')], current: 'live:t1' });

    await waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
  });

  it('does not notify while muted and does not replay after unmuting', async () => {
    stubNotification('granted');
    const { result, rerender } = renderNotifications([session('working')], 'live:other');
    act(() => result.current.disable());

    rerender({ live: [session('done')], current: 'live:other' });
    await waitFor(() => expect(deliver).not.toHaveBeenCalled());

    await act(() => result.current.enable());
    rerender({ live: [session('done')], current: 'live:other' });
    await waitFor(() => expect(deliver).not.toHaveBeenCalled());
  });
});
