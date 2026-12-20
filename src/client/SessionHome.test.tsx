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

const onArchive = vi.fn();
const onDelete = vi.fn();

function renderHome(
  data: BootstrapData,
  onResume = vi.fn(),
  onSettings = vi.fn(),
  options: { busy?: boolean; onCleanup?: () => void } = {},
): ReturnType<typeof vi.fn> {
  render(
    <SessionHome
      data={data}
      busy={options.busy ?? false}
      notifications={{
        state: 'granted',
        enabled: true,
        enable: vi.fn().mockResolvedValue(undefined),
        disable: vi.fn(),
      }}
      onNew={vi.fn()}
      onSettings={onSettings}
      onOpen={vi.fn()}
      onResume={onResume}
      onArchive={onArchive}
      onDelete={onDelete}
      onCleanup={options.onCleanup}
    />,
  );
  return onResume;
}

function showHistory(): void {
  fireEvent.click(screen.getByRole('button', { name: /History/ }));
}

afterEach(() => cleanup());

describe('SessionHome header', () => {
  it('opens settings from the top-level header', () => {
    const onSettings = vi.fn();
    renderHome(bootstrap(), vi.fn(), onSettings);

    const settings = screen.getByRole('button', { name: 'Settings' });
    expect(settings.getAttribute('title')).toBe('Settings');
    fireEvent.click(settings);
    expect(onSettings).toHaveBeenCalledTimes(1);
  });
});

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

describe('SessionHome detached subagent work', () => {
  it('marks a live card whose detached subagents are working', () => {
    renderHome(
      bootstrap({
        liveSessions: [
          session({
            id: 'live:1',
            kind: 'live',
            status: 'idle',
            asyncRuns: { active: 2 },
          }),
        ],
      }),
    );

    const chip = screen.getByLabelText('2 subagents working in the background');
    expect(chip.className).toBe('session-async-chip');
    expect(chip.getAttribute('title')).toBe('2 subagents working in the background');
    expect(chip.textContent).toBe('2 subagents working');
    // The Pi status badge stays separate from detached work.
    expect(screen.getByText('Idle')).toBeTruthy();
  });

  it('uses singular wording for one detached subagent', () => {
    renderHome(
      bootstrap({
        liveSessions: [
          session({ id: 'live:1', kind: 'live', status: 'idle', asyncRuns: { active: 1 } }),
        ],
      }),
    );

    expect(screen.getByLabelText('1 subagent working in the background').textContent).toBe(
      '1 subagent working',
    );
  });

  it('renders no background-work chip when asyncRuns is absent', () => {
    renderHome(
      bootstrap({
        liveSessions: [session({ id: 'live:1', kind: 'live', status: 'idle' })],
      }),
    );

    expect(document.querySelector('.session-async-chip')).toBeNull();
    expect(screen.queryByText(/subagents? working/)).toBeNull();
  });
});

describe('SessionHome card actions', () => {
  it('orders resume, archive, and delete on historical workspace cards', () => {
    renderHome(bootstrap({ historicalSessions: [session({ workspace: { archived: false } })] }));
    showHistory();

    const actions = document.querySelector('.session-card-actions');
    expect(actions).not.toBeNull();
    expect(
      [...(actions?.querySelectorAll('button') ?? [])].map((button) => button.ariaLabel),
    ).toEqual(['Resume in Hurrdurr', 'Archive workspace', 'Delete session']);
  });

  it('deletes a historical conversation straight from the history card', () => {
    const historical = session({ workspace: { archived: false } });
    renderHome(bootstrap({ historicalSessions: [historical] }));
    showHistory();

    const remove = screen.getByRole('button', { name: 'Delete session' });
    expect(remove.getAttribute('title')).toBe('Delete session');
    expect(remove.textContent).toBe('');

    fireEvent.click(remove);
    expect(onDelete).toHaveBeenCalledWith(historical);
  });

  it('keeps delete available for archived workspaces', () => {
    const historical = session({ workspace: { archived: true } });
    renderHome(bootstrap({ historicalSessions: [historical] }));
    showHistory();

    fireEvent.click(screen.getByRole('button', { name: 'Delete session' }));
    expect(onDelete).toHaveBeenCalledWith(historical);
  });

  it('deletes a legacy conversation without a managed workspace', () => {
    const historical = session();
    renderHome(bootstrap({ historicalSessions: [historical] }));
    showHistory();

    const actions = document.querySelector('.session-card-actions');
    expect(
      [...(actions?.querySelectorAll('button') ?? [])].map((button) => button.ariaLabel),
    ).toEqual(['Resume in Hurrdurr', 'Delete session']);

    fireEvent.click(screen.getByRole('button', { name: 'Delete session' }));
    expect(onDelete).toHaveBeenCalledWith(historical);
  });

  it('offers no delete control on the live tab', () => {
    renderHome(
      bootstrap({
        liveSessions: [
          session({ id: 'live:1', kind: 'live', status: 'idle', workspace: { archived: false } }),
        ],
      }),
    );

    expect(screen.queryByRole('button', { name: 'Delete session' })).toBeNull();
  });

  afterEach(() => onDelete.mockReset());
});

describe('SessionHome history cleanup', () => {
  it('opens bulk cleanup from a secondary History-tab button', () => {
    const onCleanup = vi.fn();
    renderHome(bootstrap({ historicalSessions: [session()] }), vi.fn(), vi.fn(), { onCleanup });

    expect(screen.queryByRole('button', { name: 'Clean up old sessions' })).toBeNull();
    showHistory();

    const cleanup = screen.getByRole('button', { name: 'Clean up old sessions' });
    expect(cleanup.className).toContain('cleanup-sessions-button');
    expect(cleanup.getAttribute('title')).toBe('Clean up old sessions');
    expect(cleanup.textContent).toBe('Clean up');
    expect((cleanup as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(cleanup);
    expect(onCleanup).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /Live/ }));
    expect(screen.queryByRole('button', { name: 'Clean up old sessions' })).toBeNull();
  });

  it('disables bulk cleanup when there are no historical sessions', () => {
    renderHome(bootstrap(), vi.fn(), vi.fn(), { onCleanup: vi.fn() });
    showHistory();

    expect(
      (screen.getByRole('button', { name: 'Clean up old sessions' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('disables bulk cleanup while the app is busy', () => {
    renderHome(bootstrap({ historicalSessions: [session()] }), vi.fn(), vi.fn(), {
      busy: true,
      onCleanup: vi.fn(),
    });
    showHistory();

    expect(
      (screen.getByRole('button', { name: 'Clean up old sessions' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('omits bulk cleanup when the parent provides no handler', () => {
    renderHome(bootstrap({ historicalSessions: [session()] }));
    showHistory();

    expect(screen.queryByRole('button', { name: 'Clean up old sessions' })).toBeNull();
  });
});

describe('SessionHome workspace archival', () => {
  afterEach(() => onArchive.mockReset());

  it('archives a historical workspace straight from the history card', () => {
    const historical = session({ workspace: { archived: false } });
    renderHome(bootstrap({ historicalSessions: [historical] }));
    showHistory();

    const archive = screen.getByRole('button', { name: 'Archive workspace' });
    expect(archive.getAttribute('title')).toBe('Archive workspace');
    expect(archive.textContent).toBe('');

    fireEvent.click(archive);
    expect(onArchive).toHaveBeenCalledWith(historical);
  });

  it('hides the archive control once the workspace is archived', () => {
    renderHome(bootstrap({ historicalSessions: [session({ workspace: { archived: true } })] }));
    showHistory();

    expect(screen.queryByRole('button', { name: 'Archive workspace' })).toBeNull();
    expect(screen.getByText('Archived')).toBeDefined();
    // Resume still materializes the retained branch.
    expect(screen.getByRole('button', { name: 'Resume in Hurrdurr' })).toBeTruthy();
  });

  it('offers no archive control for sessions without a managed workspace', () => {
    renderHome(bootstrap({ historicalSessions: [session()] }));
    showHistory();

    expect(screen.queryByRole('button', { name: 'Archive workspace' })).toBeNull();
    expect(screen.queryByText('Archived')).toBeNull();
  });

  it('offers no archive control on the live tab', () => {
    renderHome(
      bootstrap({
        liveSessions: [
          session({ id: 'live:1', kind: 'live', status: 'idle', workspace: { archived: false } }),
        ],
      }),
    );

    expect(screen.queryByRole('button', { name: 'Archive workspace' })).toBeNull();
  });
});
