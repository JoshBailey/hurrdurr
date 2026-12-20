// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MAX_SESSION_CLEANUP,
  type ProjectInfo,
  type SessionCleanupResult,
  type SessionSummary,
} from '../shared/types';
import { CleanupSessionsDialog } from './CleanupSessionsDialog';

const DAY_MS = 24 * 60 * 60 * 1000;
const projects: ProjectInfo[] = [{ name: 'Alpha', path: '/tmp/alpha' }];

function daysAgo(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

function historySession(
  overrides: Partial<SessionSummary> & { path: string; name: string },
): SessionSummary {
  const { path, name, ...rest } = overrides;
  return {
    id: `history:${path}`,
    kind: 'history',
    path,
    name,
    cwd: '/tmp/alpha',
    preview: '',
    messageCount: 3,
    modified: daysAgo(60),
    ...rest,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('CleanupSessionsDialog', () => {
  it('lists historical sessions oldest first and preselects only those older than 30 days', () => {
    const sessions: SessionSummary[] = [
      {
        id: 'live:t1',
        kind: 'live',
        paneId: 't1',
        path: '/sessions/live.jsonl',
        name: 'Live session',
        cwd: '/tmp/alpha',
        preview: '',
        messageCount: 1,
        modified: daysAgo(90),
      },
      {
        ...historySession({ path: '/sessions/pathless.jsonl', name: 'Pathless session' }),
        path: undefined,
      },
      historySession({
        path: '/sessions/oldest.jsonl',
        name: 'Oldest session',
        modified: daysAgo(90),
        repositoryName: 'Managed repo',
        messageCount: 4,
        workspace: { archived: true },
      }),
      historySession({
        path: '/sessions/old.jsonl',
        name: 'Old session',
        modified: daysAgo(45),
      }),
      historySession({
        path: '/sessions/recent.jsonl',
        name: 'Recent session',
        modified: daysAgo(10),
      }),
      historySession({
        path: '/sessions/undated.jsonl',
        name: 'Undated session',
        modified: 'not-a-date',
      }),
    ];

    render(
      <CleanupSessionsDialog
        sessions={sessions}
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCleanup={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: 'Clean up old sessions' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBe('cleanup-sessions-title');

    const checkboxes = within(dialog).getAllByRole('checkbox') as HTMLInputElement[];
    expect(checkboxes.map((checkbox) => checkbox.getAttribute('aria-label'))).toEqual([
      'Select Oldest session',
      'Select Old session',
      'Select Recent session',
      'Select Undated session',
    ]);
    expect(checkboxes.map((checkbox) => checkbox.checked)).toEqual([true, true, false, false]);

    expect(within(dialog).queryByText('Live session')).toBeNull();
    expect(within(dialog).queryByText('Pathless session')).toBeNull();

    const oldestRow = checkboxes[0]!.closest('li')!;
    expect(within(oldestRow).getByText('Managed repo')).toBeDefined();
    expect(within(oldestRow).getByText('4 messages')).toBeDefined();
    expect(within(oldestRow).getByText('Archived')).toBeDefined();
    expect(oldestRow.querySelector('time')?.getAttribute('datetime')).toBeTruthy();

    const oldRow = checkboxes[1]!.closest('li')!;
    expect(within(oldRow).getByText('Alpha')).toBeDefined();
    const undatedRow = checkboxes[3]!.closest('li')!;
    expect(within(undatedRow).getByText('Unknown date')).toBeDefined();
  });

  it('does not preselect a session modified exactly 30 days ago', () => {
    const sessions = [
      historySession({
        path: '/sessions/just-recent.jsonl',
        name: 'Just recent',
        modified: new Date(Date.now() - 30 * DAY_MS + 60_000).toISOString(),
      }),
      historySession({
        path: '/sessions/just-old.jsonl',
        name: 'Just old',
        modified: new Date(Date.now() - 30 * DAY_MS - 60_000).toISOString(),
      }),
    ];

    render(
      <CleanupSessionsDialog
        sessions={sessions}
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCleanup={vi.fn()}
      />,
    );

    expect(
      (screen.getByRole('checkbox', { name: 'Select Just recent' }) as HTMLInputElement).checked,
    ).toBe(false);
    expect(
      (screen.getByRole('checkbox', { name: 'Select Just old' }) as HTMLInputElement).checked,
    ).toBe(true);
  });

  it('supports quick selection, manual toggling, and disables deletion at zero or over the limit', () => {
    const sessions = [
      historySession({ path: '/sessions/old.jsonl', name: 'Old session', modified: daysAgo(45) }),
      historySession({
        path: '/sessions/recent.jsonl',
        name: 'Recent session',
        modified: daysAgo(10),
      }),
    ];

    render(
      <CleanupSessionsDialog
        sessions={sessions}
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCleanup={vi.fn()}
      />,
    );

    expect(
      (screen.getByRole('button', { name: 'Delete 1 session' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Old session' }));
    expect(
      (screen.getByRole('button', { name: 'Delete 0 sessions' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Select all' }));
    expect(
      (screen.getByRole('button', { name: 'Delete 2 sessions' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(
      (screen.getByRole('button', { name: 'Delete 0 sessions' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Select older than 30 days' }));
    expect(
      (screen.getByRole('button', { name: 'Delete 1 session' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Recent session' }));
    expect(
      (screen.getByRole('button', { name: 'Delete 2 sessions' }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('shows a limit message and disables deletion when more than MAX_SESSION_CLEANUP are selected', () => {
    const sessions = Array.from({ length: MAX_SESSION_CLEANUP + 1 }, (_, index) =>
      historySession({
        path: `/sessions/old-${index}.jsonl`,
        name: `Old session ${index}`,
        modified: daysAgo(60),
      }),
    );

    render(
      <CleanupSessionsDialog
        sessions={sessions}
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCleanup={vi.fn()}
      />,
    );

    expect(
      screen.getByText(new RegExp(`Select at most ${MAX_SESSION_CLEANUP} sessions at a time`)),
    ).toBeDefined();
    expect(
      (
        screen.getByRole('button', {
          name: `Delete ${MAX_SESSION_CLEANUP + 1} sessions`,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Old session 0' }));

    expect(screen.queryByText(/Select at most/)).toBeNull();
    expect(
      (
        screen.getByRole('button', {
          name: `Delete ${MAX_SESSION_CLEANUP} sessions`,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it('closes on Escape and backdrop clicks when idle but blocks both while busy', () => {
    const sessions = [historySession({ path: '/sessions/old.jsonl', name: 'Old session' })];
    const onCancel = vi.fn();
    const { rerender } = render(
      <CleanupSessionsDialog
        sessions={sessions}
        projects={projects}
        busy={false}
        onCancel={onCancel}
        onCleanup={vi.fn()}
      />,
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);

    const backdrop = screen.getByRole('dialog').parentElement!;
    fireEvent.mouseDown(backdrop);
    expect(onCancel).toHaveBeenCalledTimes(2);

    rerender(
      <CleanupSessionsDialog
        sessions={sessions}
        projects={projects}
        busy
        onCancel={onCancel}
        onCleanup={vi.fn()}
      />,
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.mouseDown(backdrop);
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(
      (screen.getByRole('checkbox', { name: 'Select Old session' }) as HTMLInputElement).disabled,
    ).toBe(true);
  });

  it('confirms selected paths with discard false and shows the outcome summary', async () => {
    const sessions = [
      historySession({
        path: '/sessions/oldest.jsonl',
        name: 'Oldest session',
        modified: daysAgo(90),
      }),
      historySession({ path: '/sessions/old.jsonl', name: 'Old session', modified: daysAgo(45) }),
    ];
    const onCleanup = vi.fn().mockResolvedValue({
      deleted: ['/sessions/oldest.jsonl'],
      skipped: [
        {
          path: '/sessions/old.jsonl',
          code: 'session_active',
          message: 'Session is still live.',
        },
      ],
    } satisfies SessionCleanupResult);

    render(
      <CleanupSessionsDialog
        sessions={sessions}
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCleanup={onCleanup}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete 2 sessions' }));

    expect(onCleanup).toHaveBeenCalledWith(
      ['/sessions/oldest.jsonl', '/sessions/old.jsonl'],
      false,
    );
    expect(await screen.findByText('Deleted 1 session.')).toBeDefined();
    expect(screen.getByText('Old session')).toBeDefined();
    expect(screen.getByText('session_active')).toBeDefined();
    expect(screen.getByText('Session is still live.')).toBeDefined();
  });

  it('offers a discard retry for unmerged skips only and preserves other skipped entries', async () => {
    const sessions = [
      historySession({
        path: '/sessions/clean.jsonl',
        name: 'Clean session',
        modified: daysAgo(90),
      }),
      historySession({
        path: '/sessions/unmerged.jsonl',
        name: 'Unmerged session',
        modified: daysAgo(60),
      }),
      historySession({
        path: '/sessions/live.jsonl',
        name: 'Live history session',
        modified: daysAgo(45),
      }),
    ];
    const onCleanup = vi
      .fn()
      .mockResolvedValueOnce({
        deleted: ['/sessions/clean.jsonl'],
        skipped: [
          {
            path: '/sessions/unmerged.jsonl',
            code: 'unmerged_session_changes',
            message: 'Branch has unmerged commits.',
          },
          {
            path: '/sessions/live.jsonl',
            code: 'session_active',
            message: 'Session is still live.',
          },
        ],
      } satisfies SessionCleanupResult)
      .mockResolvedValueOnce({
        deleted: ['/sessions/unmerged.jsonl'],
        skipped: [],
      } satisfies SessionCleanupResult);

    render(
      <CleanupSessionsDialog
        sessions={sessions}
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCleanup={onCleanup}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete 3 sessions' }));
    expect(onCleanup).toHaveBeenNthCalledWith(
      1,
      ['/sessions/clean.jsonl', '/sessions/unmerged.jsonl', '/sessions/live.jsonl'],
      false,
    );

    const retryButton = await screen.findByRole('button', {
      name: 'Delete and discard unmerged commits',
    });
    fireEvent.click(retryButton);

    expect(onCleanup).toHaveBeenNthCalledWith(2, ['/sessions/unmerged.jsonl'], true);
    expect(await screen.findByText('Deleted 2 sessions.')).toBeDefined();
    expect(screen.getByText('Live history session')).toBeDefined();
    expect(screen.getByText('Session is still live.')).toBeDefined();
    expect(screen.queryByText('Branch has unmerged commits.')).toBeNull();
    expect(
      screen.queryByRole('button', { name: 'Delete and discard unmerged commits' }),
    ).toBeNull();
  });

  it('shows an inline alert on API failure and keeps the selection for retry', async () => {
    const sessions = [historySession({ path: '/sessions/old.jsonl', name: 'Old session' })];
    const onCleanup = vi
      .fn()
      .mockRejectedValueOnce(new Error('Could not delete the sessions.'))
      .mockResolvedValueOnce({
        deleted: ['/sessions/old.jsonl'],
        skipped: [],
      } satisfies SessionCleanupResult);

    render(
      <CleanupSessionsDialog
        sessions={sessions}
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCleanup={onCleanup}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete 1 session' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not delete the sessions.');
    expect(
      (screen.getByRole('checkbox', { name: 'Select Old session' }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Delete 1 session' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Delete 1 session' }));

    expect(await screen.findByText('Deleted 1 session.')).toBeDefined();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(onCleanup).toHaveBeenCalledTimes(2);
  });

  it('keeps the outcome available when the discard retry fails', async () => {
    const sessions = [
      historySession({
        path: '/sessions/unmerged.jsonl',
        name: 'Unmerged session',
        modified: daysAgo(90),
      }),
    ];
    const onCleanup = vi
      .fn()
      .mockResolvedValueOnce({
        deleted: [],
        skipped: [
          {
            path: '/sessions/unmerged.jsonl',
            code: 'unmerged_session_changes',
            message: 'Branch has unmerged commits.',
          },
        ],
      } satisfies SessionCleanupResult)
      .mockRejectedValueOnce(new Error('Git is busy.'));

    render(
      <CleanupSessionsDialog
        sessions={sessions}
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCleanup={onCleanup}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete 1 session' }));
    const retryButton = await screen.findByRole('button', {
      name: 'Delete and discard unmerged commits',
    });
    fireEvent.click(retryButton);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Git is busy.');
    expect(screen.getByText('Deleted 0 sessions.')).toBeDefined();
    expect(screen.getByText('Unmerged session')).toBeDefined();
    expect(screen.getByText('Branch has unmerged commits.')).toBeDefined();
    expect(
      screen.getByRole('button', { name: 'Delete and discard unmerged commits' }),
    ).toBeDefined();
  });

  it('disables controls while a cleanup request is pending', async () => {
    const sessions = [historySession({ path: '/sessions/old.jsonl', name: 'Old session' })];
    const pending = deferred<SessionCleanupResult>();
    const onCleanup = vi.fn(() => pending.promise);
    const onCancel = vi.fn();

    render(
      <CleanupSessionsDialog
        sessions={sessions}
        projects={projects}
        busy={false}
        onCancel={onCancel}
        onCleanup={onCleanup}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete 1 session' }));

    expect((screen.getByRole('button', { name: 'Deleting…' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(
      (screen.getByRole('checkbox', { name: 'Select Old session' }) as HTMLInputElement).disabled,
    ).toBe(true);
    expect((screen.getByRole('button', { name: 'Select all' }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.mouseDown(screen.getByRole('dialog').parentElement!);
    expect(onCancel).not.toHaveBeenCalled();

    await act(async () => {
      pending.resolve({ deleted: ['/sessions/old.jsonl'], skipped: [] });
      await pending.promise;
    });
    expect(screen.getByText('Deleted 1 session.')).toBeDefined();
  });
});
