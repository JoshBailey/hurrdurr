// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BootstrapData, SessionSummary } from '../shared/types';
import { SessionHome } from './SessionHome';

function session(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 'history:1',
    kind: 'history',
    path: '/tmp/sessions/one.jsonl',
    name: 'Session one',
    cwd: '/tmp/projects/alpha',
    preview: 'First message preview',
    messageCount: 3,
    modified: '2026-01-01T00:00:00.000Z',
    mapping: 'mapped',
    ...overrides,
  };
}

function bootstrap(overrides: Partial<BootstrapData> = {}): BootstrapData {
  return {
    projectsRoot: '/tmp/projects',
    projects: [],
    liveSessions: [],
    historicalSessions: [],
    serverTime: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function renderHome(data: BootstrapData, onResume = vi.fn()): ReturnType<typeof vi.fn> {
  render(
    <SessionHome
      data={data}
      busy={false}
      notifications={{
        state: 'granted',
        enabled: true,
        enable: vi.fn().mockResolvedValue(undefined),
        disable: vi.fn(),
        test: vi.fn().mockResolvedValue(undefined),
      }}
      onNew={vi.fn()}
      onOpen={vi.fn()}
      onResume={onResume}
    />,
  );
  return onResume;
}

function showHistory(): void {
  fireEvent.click(screen.getByRole('button', { name: /History/ }));
}

afterEach(() => cleanup());

describe('SessionHome session cards', () => {
  it('shows the message count without the first-message preview', () => {
    renderHome(bootstrap({ historicalSessions: [session()] }));
    showHistory();

    expect(screen.queryByText('First message preview')).toBeNull();
    expect(screen.getByText('3 messages')).toBeDefined();
  });

  it('prefers the session repository name when present', () => {
    renderHome(
      bootstrap({
        projects: [{ name: 'Alpha', path: '/tmp/projects/alpha' }],
        historicalSessions: [session({ repositoryName: 'explicit-repo' })],
      }),
    );
    showHistory();

    expect(screen.getByText('explicit-repo')).toBeDefined();
    expect(screen.queryByText('Alpha')).toBeNull();
  });

  it('falls back to a project matched by cwd prefix', () => {
    renderHome(
      bootstrap({
        projects: [{ name: 'Alpha', path: '/tmp/projects/alpha' }],
        historicalSessions: [session({ cwd: '/tmp/projects/alpha/packages/app' })],
      }),
    );
    showHistory();

    expect(screen.getByText('Alpha')).toBeDefined();
  });

  it('falls back to the cwd basename when no project matches', () => {
    renderHome(
      bootstrap({
        projects: [{ name: 'Alpha', path: '/tmp/projects/alpha' }],
        historicalSessions: [session({ cwd: '/tmp/elsewhere/beta' })],
      }),
    );
    showHistory();

    expect(screen.getByText('beta')).toBeDefined();
  });

  it('falls back to an unknown repository label', () => {
    renderHome(bootstrap({ historicalSessions: [session({ cwd: '/' })] }));
    showHistory();

    expect(screen.getByText('Unknown repository')).toBeDefined();
  });

  it('resumes historical sessions from an icon-only title-row control', () => {
    const onResume = renderHome(bootstrap({ historicalSessions: [session()] }));
    showHistory();

    const resume = screen.getByRole('button', { name: 'Resume in Hurrdurr' });
    expect(resume.getAttribute('title')).toBe('Resume in Hurrdurr');
    expect(resume.textContent).toBe('');

    fireEvent.click(resume);
    expect(onResume).toHaveBeenCalledWith('/tmp/sessions/one.jsonl');
  });

  it('does not offer resume on live sessions', () => {
    renderHome(
      bootstrap({
        liveSessions: [session({ id: 'live:1', kind: 'live', status: 'idle' })],
      }),
    );

    expect(screen.queryByRole('button', { name: 'Resume in Hurrdurr' })).toBeNull();
  });
});
