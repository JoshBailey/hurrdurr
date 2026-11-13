// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BootstrapData, SessionDetail, SessionSummary } from '../shared/types';
import App from './App';

const mocks = vi.hoisted(() => ({
  bootstrap: vi.fn(),
  liveDetail: vi.fn(),
  historyDetail: vi.fn(),
  subscribe: vi.fn(),
}));

vi.mock('./api', () => ({
  api: {
    bootstrap: mocks.bootstrap,
    liveDetail: mocks.liveDetail,
    historyDetail: mocks.historyDetail,
  },
  subscribe: mocks.subscribe,
}));

const liveSession: SessionSummary = {
  id: 'live:t99',
  kind: 'live',
  paneId: 't99',
  path: '/tmp/session.jsonl',
  name: 'Refresh test',
  cwd: '/tmp/project',
  preview: 'Still here',
  messageCount: 1,
  modified: '2026-01-01T00:00:00.000Z',
  status: 'idle',
  mapping: 'mapped',
};

const bootstrapData: BootstrapData = {
  projectsRoot: '/tmp',
  projects: [],
  liveSessions: [liveSession],
  historicalSessions: [],
  serverTime: '2026-01-01T00:00:00.000Z',
};

const sessionDetail: SessionDetail = {
  summary: liveSession,
  items: [],
  stats: {
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      totalTokens: 0,
      cost: 0,
    },
  },
};

beforeEach(() => {
  window.history.replaceState({}, '', '/');
  mocks.bootstrap.mockResolvedValue(bootstrapData);
  mocks.liveDetail.mockResolvedValue(sessionDetail);
  mocks.historyDetail.mockResolvedValue(sessionDetail);
  mocks.subscribe.mockReturnValue(vi.fn());
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('App session location', () => {
  it('restores the session identified by the URL after a refresh', async () => {
    window.history.replaceState({}, '', '/?session=live%3At99');

    render(<App />);

    expect(await screen.findByRole('button', { name: 'Back to sessions' })).toBeTruthy();
    expect(screen.getByText('Refresh test')).toBeTruthy();
    expect(mocks.liveDetail).toHaveBeenCalledWith(liveSession);
    expect(new URL(window.location.href).searchParams.get('session')).toBe('live:t99');
  });

  it('restores a historical session identified by the URL', async () => {
    const historicalSession: SessionSummary = {
      ...liveSession,
      id: 'history:session-file',
      kind: 'history',
      paneId: undefined,
    };
    mocks.bootstrap.mockResolvedValue({
      ...bootstrapData,
      liveSessions: [],
      historicalSessions: [historicalSession],
    });
    window.history.replaceState({}, '', '/?session=history%3Asession-file');

    render(<App />);

    expect(await screen.findByRole('button', { name: 'Back to sessions' })).toBeTruthy();
    expect(mocks.historyDetail).toHaveBeenCalledWith('/tmp/session.jsonl');
    expect(mocks.liveDetail).not.toHaveBeenCalled();
  });

  it('stores the opened session in the URL and clears it on Back', async () => {
    render(<App />);

    fireEvent.click(await screen.findByText('Refresh test'));

    expect(await screen.findByRole('button', { name: 'Back to sessions' })).toBeTruthy();
    expect(new URL(window.location.href).searchParams.get('session')).toBe('live:t99');

    fireEvent.click(screen.getByRole('button', { name: 'Back to sessions' }));

    expect(await screen.findByText('Refresh test')).toBeTruthy();
    expect(new URL(window.location.href).searchParams.has('session')).toBe(false);
  });

  it('follows browser history without adding another entry', async () => {
    render(<App />);
    fireEvent.click(await screen.findByText('Refresh test'));
    await screen.findByRole('button', { name: 'Back to sessions' });

    window.history.replaceState({}, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(await screen.findByText('Refresh test')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Back to sessions' })).toBeNull();

    window.history.replaceState({}, '', '/?session=live%3At99');
    window.dispatchEvent(new PopStateEvent('popstate'));

    await waitFor(() => expect(mocks.liveDetail).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('button', { name: 'Back to sessions' })).toBeTruthy();
  });
});
