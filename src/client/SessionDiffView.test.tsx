// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionDiff, SessionSummary } from '../shared/types';
import { SessionDiffView } from './SessionDiffView';

const mocks = vi.hoisted(() => ({
  sessionDiff: vi.fn(),
  archiveWorkspace: vi.fn(),
  deleteSession: vi.fn(),
  writeText: vi.fn(),
}));
vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return {
    ApiError: actual.ApiError,
    api: {
      sessionDiff: mocks.sessionDiff,
      archiveWorkspace: mocks.archiveWorkspace,
      deleteSession: mocks.deleteSession,
    },
  };
});

afterEach(() => cleanup());

beforeEach(() => {
  mocks.sessionDiff.mockReset();
  mocks.archiveWorkspace.mockReset();
  mocks.deleteSession.mockReset();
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

const workspaceButtonName = `Copy workspace path: ${WORKTREE_PATH}`;

const MULTI_FILE_PATCH = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,2 +1,2 @@',
  ' keep',
  '-old',
  '+new',
  'diff --git a/old.ts b/renamed.ts',
  'similarity index 80%',
  'rename from old.ts',
  'rename to renamed.ts',
  '--- a/old.ts',
  '+++ b/renamed.ts',
  '@@ -1,2 +1,3 @@',
  ' keep',
  '-before',
  '+after',
  '+extra',
  'diff --git a/gone.ts b/gone.ts',
  'deleted file mode 100644',
  'index 1111111..0000000',
  '--- a/gone.ts',
  '+++ /dev/null',
  '@@ -1 +0,0 @@',
  '-gone',
  'diff --git a/created.ts b/created.ts',
  'new file mode 100644',
  'index 0000000..1111111',
  '--- /dev/null',
  '+++ b/created.ts',
  '@@ -0,0 +1,2 @@',
  '+first',
  '+second',
  'diff --git a/logo.png b/logo.png',
  'index 1111111..2222222 100644',
  'Binary files a/logo.png and b/logo.png differ',
].join('\n');

function multiFileDiff(): SessionDiff {
  return { ...diff(), patch: MULTI_FILE_PATCH };
}

function fileRow(label: string): HTMLDetailsElement {
  const path = screen.getByText(label, { selector: '.diff-file-path' });
  const details = path.closest('details');
  expect(details).not.toBeNull();
  return details as HTMLDetailsElement;
}

function rowSummary(label: string): HTMLElement {
  const summary = fileRow(label).querySelector('summary');
  expect(summary).not.toBeNull();
  return summary as HTMLElement;
}

function countsOf(label: string): { additions?: string; deletions?: string } {
  const row = fileRow(label);
  return {
    additions: row.querySelector('.diff-additions')?.textContent ?? undefined,
    deletions: row.querySelector('.diff-deletions')?.textContent ?? undefined,
  };
}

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

  it('does not reload when the parent re-renders with an equivalent summary', async () => {
    mocks.sessionDiff.mockResolvedValue(diff());
    const { rerender } = renderView();

    expect(await screen.findByText('1 file changed')).toBeTruthy();
    expect(mocks.sessionDiff).toHaveBeenCalledTimes(1);

    // Bootstrap polling rebuilds summary objects on every transcript event, so an
    // equivalent object must not restart the diff request and flash the toolbar.
    rerender(
      <SessionDiffView
        session={session()}
        refreshRevision="1"
        onChanged={vi.fn().mockResolvedValue(undefined)}
        onDeleted={vi.fn()}
      />,
    );

    expect(mocks.sessionDiff).toHaveBeenCalledTimes(1);
    expect(screen.getByText('1 file changed')).toBeTruthy();
  });

  it('shows only the workspace path in the toolbar', async () => {
    mocks.sessionDiff.mockResolvedValue(diff());
    renderView();

    const workspaceButton = await screen.findByRole('button', { name: workspaceButtonName });
    expect(workspaceButton.textContent).toBe(WORKTREE_PATH);
    expect(workspaceButton.parentElement?.className).toBe('workspace-paths');
    expect(screen.queryByText(PROJECT_PATH)).toBeNull();
    expect(screen.queryByText(BRANCH)).toBeNull();
    expect(document.querySelector('.workspace-details')).toBeNull();
  });

  it('omits the project path and archived label for archived workspaces', async () => {
    mocks.sessionDiff.mockResolvedValue(diff({ archived: true }));
    renderView();

    await screen.findByRole('button', { name: workspaceButtonName });
    expect(screen.queryByText(PROJECT_PATH)).toBeNull();
    expect(screen.queryByText(/Archived/)).toBeNull();
  });

  it('omits the workspace path button until the diff is known', async () => {
    let resolveDiff: ((value: SessionDiff) => void) | undefined;
    mocks.sessionDiff.mockImplementation(
      () =>
        new Promise<SessionDiff>((resolve) => {
          resolveDiff = resolve;
        }),
    );
    renderView();

    expect(screen.queryByRole('button', { name: /copy .* path/i })).toBeNull();

    await act(async () => {
      resolveDiff?.(diff());
    });
    expect(await screen.findByRole('button', { name: workspaceButtonName })).toBeTruthy();
  });

  it('shows no path button when the diff cannot be read', async () => {
    mocks.sessionDiff.mockRejectedValue(new Error('Could not read session changes.'));
    renderView({ summary: session({ cwd: '' }) });

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /copy .* path/i })).toBeNull();
  });
});

describe('SessionDiffView path copying', () => {
  it('writes the workspace path to the clipboard and clears the copied feedback', async () => {
    mocks.sessionDiff.mockResolvedValue(diff());
    renderView();

    const workspaceButton = await screen.findByRole('button', { name: workspaceButtonName });
    vi.useFakeTimers();
    try {
      fireEvent.click(workspaceButton);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(mocks.writeText).toHaveBeenCalledWith(WORKTREE_PATH);
      const copiedButton = screen.getByRole('button', { name: 'Copied workspace path' });
      expect(copiedButton.className).toContain('is-copied');
      expect(copiedButton.textContent).toBe(`${WORKTREE_PATH}Copied`);

      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(screen.getByRole('button', { name: workspaceButtonName })).toBeTruthy();
      expect(screen.queryByText('Copied')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports clipboard failures and keeps the diff visible', async () => {
    mocks.writeText.mockRejectedValue(new Error('Clipboard unavailable'));
    mocks.sessionDiff.mockResolvedValue(diff());
    renderView();

    const workspaceButton = await screen.findByRole('button', { name: workspaceButtonName });
    await act(async () => {
      fireEvent.click(workspaceButton);
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Could not copy the workspace path. Select it and copy it manually.',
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
    // A background reload must not flash the workspace controls into their disabled style.
    expect(
      (screen.getByRole('button', { name: 'Archive workspace' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(
      (screen.getByRole('button', { name: 'Delete session' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    await act(async () => {
      resolveSecond?.(diff());
    });
    expect(screen.getByText('1 file changed')).toBeTruthy();
  });
});

describe('SessionDiffView file groups', () => {
  it('renders one collapsed disclosure per file with readable labels and counts', async () => {
    mocks.sessionDiff.mockResolvedValue(multiFileDiff());
    renderView();

    expect(await screen.findByText('5 files changed')).toBeTruthy();
    const group = screen.getByRole('group', { name: 'Session diff' });
    const details = Array.from(group.querySelectorAll<HTMLDetailsElement>('.diff-file'));
    expect(details).toHaveLength(5);
    expect(details.every((item) => item.open === false)).toBe(true);

    expect(countsOf('src/a.ts')).toEqual({ additions: '+1', deletions: '−1' });
    expect(countsOf('old.ts → renamed.ts')).toEqual({ additions: '+2', deletions: '−1' });
    expect(countsOf('gone.ts')).toEqual({ additions: '+0', deletions: '−1' });
    expect(countsOf('created.ts')).toEqual({ additions: '+2', deletions: '−0' });
    expect(countsOf('logo.png')).toEqual({ additions: undefined, deletions: undefined });
    expect(fileRow('logo.png').querySelector('.diff-file-hint')?.textContent).toBe('binary');
    expect(screen.getByLabelText('Diff for renamed.ts')).toBeTruthy();

    const toolbar = document.querySelector('.working-tree-summary');
    expect(toolbar?.textContent).toBe('5 files changed+5−3');
    const additions = Array.from(
      document.querySelectorAll('.diff-file-summary .diff-additions'),
    ).map((node) => Number(node.textContent?.slice(1)));
    const deletions = Array.from(
      document.querySelectorAll('.diff-file-summary .diff-deletions'),
    ).map((node) => Number(node.textContent?.slice(1)));
    expect(additions.reduce((total, value) => total + value, 0)).toBe(5);
    expect(deletions.reduce((total, value) => total + value, 0)).toBe(3);
  });

  it('opens only the clicked file and collapses it again', async () => {
    mocks.sessionDiff.mockResolvedValue(multiFileDiff());
    renderView();

    expect(await screen.findByText('5 files changed')).toBeTruthy();
    fireEvent.click(rowSummary('src/a.ts'));
    expect(fileRow('src/a.ts').open).toBe(true);
    expect(fileRow('created.ts').open).toBe(false);
    expect(fileRow('logo.png').open).toBe(false);

    fireEvent.click(rowSummary('created.ts'));
    expect(fileRow('src/a.ts').open).toBe(true);
    expect(fileRow('created.ts').open).toBe(true);

    fireEvent.click(rowSummary('src/a.ts'));
    expect(fileRow('src/a.ts').open).toBe(false);
    expect(fileRow('created.ts').open).toBe(true);
  });

  it('keeps an open file expanded when a refresh returns the same files', async () => {
    mocks.sessionDiff.mockResolvedValue(multiFileDiff());
    const { rerender } = renderView();

    expect(await screen.findByText('5 files changed')).toBeTruthy();
    fireEvent.click(rowSummary('src/a.ts'));
    expect(fileRow('src/a.ts').open).toBe(true);

    rerender(
      <SessionDiffView
        session={session()}
        refreshRevision="2"
        onChanged={vi.fn().mockResolvedValue(undefined)}
        onDeleted={vi.fn()}
      />,
    );
    await waitFor(() => expect(mocks.sessionDiff).toHaveBeenCalledTimes(2));
    expect(fileRow('src/a.ts').open).toBe(true);
    expect(fileRow('created.ts').open).toBe(false);
    expect(mocks.sessionDiff).toHaveBeenCalledTimes(2);
  });
});
