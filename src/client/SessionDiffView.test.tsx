// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionDiff, SessionSummary } from '../shared/types';
import { SessionDiffView } from './SessionDiffView';

const mocks = vi.hoisted(() => ({
  sessionDiff: vi.fn(),
  archiveWorkspace: vi.fn(),
  deleteWorkspace: vi.fn(),
  writeText: vi.fn(),
}));
vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return {
    ApiError: actual.ApiError,
    api: {
      sessionDiff: mocks.sessionDiff,
      archiveWorkspace: mocks.archiveWorkspace,
      deleteWorkspace: mocks.deleteWorkspace,
    },
  };
});

afterEach(() => cleanup());

beforeEach(() => {
  mocks.sessionDiff.mockReset();
  mocks.archiveWorkspace.mockReset();
  mocks.deleteWorkspace.mockReset();
  mocks.writeText.mockReset();
  mocks.writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: mocks.writeText },
  });
});

const PROJECT_PATH = '/home/dev/projects/hurrdurr';
const WORKTREE_PATH = '/home/dev/.local/state/hurrdurr/worktrees/hurrdurr-a1';
const BRANCH = 'hurrdurr/a1';

function session(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: 'live:t99',
    kind: 'history',
    paneId: 't99',
    path: '/tmp/session.jsonl',
    name: 'Toolbar polish',
    cwd: PROJECT_PATH,
    preview: '',
    messageCount: 2,
    modified: '2026-01-01T00:00:00.000Z',
    status: 'idle',
    mapping: 'mapped',
    ...overrides,
  };
}

function diff(overrides: Partial<SessionDiff['workspace']> = {}): SessionDiff {
  return {
    patch: 'diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n',
    truncated: false,
    workspace: {
      projectPath: PROJECT_PATH,
      worktreePath: WORKTREE_PATH,
      branch: BRANCH,
      archived: false,
      ...overrides,
    },
  };
}

function renderView(
  props: {
    summary?: SessionSummary;
    refreshRevision?: string;
    onChanged?: () => Promise<void>;
    onDeleted?: () => void;
  } = {},
) {
  return render(
    <SessionDiffView
      session={props.summary ?? session()}
      refreshRevision={props.refreshRevision ?? '1'}
      onChanged={props.onChanged ?? vi.fn().mockResolvedValue(undefined)}
      onDeleted={props.onDeleted ?? vi.fn()}
    />,
  );
}

const projectButtonName = `Copy project path: ${PROJECT_PATH}`;
const worktreeButtonName = `Copy worktree path: ${WORKTREE_PATH}`;

describe('SessionDiffView toolbar', () => {
  it('loads changes automatically and offers no manual refresh control', async () => {
    mocks.sessionDiff.mockResolvedValue(diff());
    const { rerender } = renderView();

    expect(await screen.findByText('1 file changed')).toBeTruthy();
    expect(document.querySelector('.working-tree-toolbar .working-tree-summary')).not.toBeNull();
    expect(mocks.sessionDiff).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /refresh/i })).toBeNull();
    expect(screen.queryByText(/↻/)).toBeNull();

    rerender(
      <SessionDiffView
        session={session()}
        refreshRevision="2"
        onChanged={vi.fn().mockResolvedValue(undefined)}
        onDeleted={vi.fn()}
      />,
    );
    await waitFor(() => expect(mocks.sessionDiff).toHaveBeenCalledTimes(2));
  });

  it('shows project path and worktree path on separate lines with branch apart', async () => {
    mocks.sessionDiff.mockResolvedValue(diff());
    renderView();

    const projectButton = await screen.findByRole('button', { name: projectButtonName });
    const worktreeButton = screen.getByRole('button', { name: worktreeButtonName });

    expect(projectButton.textContent).toBe(PROJECT_PATH);
    expect(worktreeButton.textContent).toBe(WORKTREE_PATH);
    expect(projectButton.parentElement?.className).toBe('workspace-paths');
    expect(worktreeButton.parentElement).toBe(projectButton.parentElement);
    expect(projectButton.parentElement?.contains(worktreeButton)).toBe(true);

    const details = projectButton
      .closest('.working-tree-heading')
      ?.querySelector('.workspace-details');
    expect(details?.textContent).toBe(BRANCH);
    expect(details?.contains(worktreeButton)).toBe(false);
  });

  it('keeps archived status with the branch line', async () => {
    mocks.sessionDiff.mockResolvedValue(diff({ archived: true }));
    renderView();

    await screen.findByRole('button', { name: projectButtonName });
    expect(screen.getByText(`${BRANCH} · Archived`)).toBeTruthy();
  });

  it('omits the worktree path button until a path is known', async () => {
    let resolveDiff: ((value: SessionDiff) => void) | undefined;
    mocks.sessionDiff.mockImplementation(
      () =>
        new Promise<SessionDiff>((resolve) => {
          resolveDiff = resolve;
        }),
    );
    renderView();

    expect(screen.getByRole('button', { name: projectButtonName })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /worktree path/i })).toBeNull();

    await act(async () => {
      resolveDiff?.(diff());
    });
    expect(await screen.findByRole('button', { name: worktreeButtonName })).toBeTruthy();
  });

  it('shows no path button when the project path is unknown', async () => {
    mocks.sessionDiff.mockRejectedValue(new Error('Could not read session changes.'));
    renderView({ summary: session({ cwd: '' }) });

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Unknown project')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /copy .* path/i })).toBeNull();
  });
});

describe('SessionDiffView path copying', () => {
  it('writes the full path to the clipboard and clears the copied feedback', async () => {
    mocks.sessionDiff.mockResolvedValue(diff());
    renderView();

    const projectButton = await screen.findByRole('button', { name: projectButtonName });
    vi.useFakeTimers();
    try {
      fireEvent.click(projectButton);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(mocks.writeText).toHaveBeenCalledWith(PROJECT_PATH);
      const copiedButton = screen.getByRole('button', { name: 'Copied project path' });
      expect(copiedButton.className).toContain('is-copied');
      expect(copiedButton.textContent).toBe(`${PROJECT_PATH}Copied`);
      expect(screen.queryByRole('button', { name: worktreeButtonName })).toBeTruthy();

      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(screen.getByRole('button', { name: projectButtonName })).toBeTruthy();
      expect(screen.queryByText('Copied')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('copies the worktree path independently of the project path', async () => {
    mocks.sessionDiff.mockResolvedValue(diff());
    renderView();

    const worktreeButton = await screen.findByRole('button', { name: worktreeButtonName });
    await act(async () => {
      fireEvent.click(worktreeButton);
    });

    expect(mocks.writeText).toHaveBeenCalledWith(WORKTREE_PATH);
    expect(mocks.writeText).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Copied worktree path' })).toBeTruthy();
    expect(screen.getByRole('button', { name: projectButtonName })).toBeTruthy();
  });

  it('reports clipboard failures and keeps the diff visible', async () => {
    mocks.writeText.mockRejectedValue(new Error('Clipboard unavailable'));
    mocks.sessionDiff.mockResolvedValue(diff());
    renderView();

    const projectButton = await screen.findByRole('button', { name: projectButtonName });
    await act(async () => {
      fireEvent.click(projectButton);
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Could not copy the project path. Select it and copy it manually.',
    );
    expect(screen.queryByText('Copied')).toBeNull();
    expect(screen.getByText('1 file changed')).toBeTruthy();
  });
});

describe('SessionDiffView refresh indicator', () => {
  it('does not show a refreshing indicator while changes reload', async () => {
    let resolveSecond: ((value: SessionDiff) => void) | undefined;
    mocks.sessionDiff.mockResolvedValueOnce(diff()).mockImplementationOnce(
      () =>
        new Promise<SessionDiff>((resolve) => {
          resolveSecond = resolve;
        }),
    );
    const { rerender } = renderView();

    expect(await screen.findByText('1 file changed')).toBeTruthy();

    rerender(
      <SessionDiffView
        session={session()}
        refreshRevision="2"
        onChanged={vi.fn().mockResolvedValue(undefined)}
        onDeleted={vi.fn()}
      />,
    );
    await waitFor(() => expect(mocks.sessionDiff).toHaveBeenCalledTimes(2));

    const summary = document.querySelector('.working-tree-summary');
    expect(summary?.textContent).toBe('1 file changed+1−1');
    expect(screen.queryByText(/Refreshing/)).toBeNull();

    await act(async () => {
      resolveSecond?.(diff());
    });
    expect(screen.getByText('1 file changed')).toBeTruthy();
  });
});
