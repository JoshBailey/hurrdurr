// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BootstrapData, SessionDetail, SessionSummary } from '../shared/types';
import App from './App';
import { ApiError } from './api';
import { requestOpenSession } from './notifications';

const mocks = vi.hoisted(() => ({
  bootstrap: vi.fn(),
  create: vi.fn(),
  createRepository: vi.fn(),
  projectCommands: vi.fn(),
  models: vi.fn(),
  settings: vi.fn(),
  updateSettings: vi.fn(),
  liveDetail: vi.fn(),
  historyDetail: vi.fn(),
  workingTreeDiff: vi.fn(),
  archiveWorkspace: vi.fn(),
  deleteSession: vi.fn(),
  cleanupSessions: vi.fn(),
  subscribe: vi.fn(),
  pushEvent: vi.fn(),
}));

vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return {
    ...actual,
    api: {
      bootstrap: mocks.bootstrap,
      create: mocks.create,
      createRepository: mocks.createRepository,
      projectCommands: mocks.projectCommands,
      models: mocks.models,
      settings: mocks.settings,
      updateSettings: mocks.updateSettings,
      commands: vi.fn().mockResolvedValue({ commands: [] }),
      liveDetail: mocks.liveDetail,
      historyDetail: mocks.historyDetail,
      sessionDiff: mocks.workingTreeDiff,
      archiveWorkspace: mocks.archiveWorkspace,
      deleteSession: mocks.deleteSession,
      cleanupSessions: mocks.cleanupSessions,
      push: { event: mocks.pushEvent },
    },
    subscribe: mocks.subscribe,
  };
});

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

const endedSession: SessionSummary = {
  id: 'history:ended',
  kind: 'history',
  path: '/tmp/session.jsonl',
  name: 'Refresh test',
  cwd: '/tmp/project',
  preview: 'Still here',
  messageCount: 1,
  modified: '2026-01-01T00:00:00.000Z',
  mapping: 'mapped',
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

function setDesktop(desktop: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: desktop,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
}

beforeEach(() => {
  mocks.pushEvent.mockReset().mockResolvedValue({ ok: true });
  window.history.replaceState({}, '', '/');
  setDesktop(false);
  mocks.bootstrap.mockResolvedValue(bootstrapData);
  mocks.create.mockReset();
  mocks.createRepository.mockReset();
  mocks.projectCommands.mockReset().mockResolvedValue({ commands: [] });
  mocks.models.mockResolvedValue({ models: [] });
  mocks.settings.mockResolvedValue({
    defaults: { model: null, thinkingLevel: null },
    info: { entries: [] },
  });
  mocks.updateSettings.mockReset().mockResolvedValue({
    defaults: { model: null, thinkingLevel: null },
    info: { entries: [] },
  });
  mocks.liveDetail.mockResolvedValue(sessionDetail);
  mocks.historyDetail.mockResolvedValue(sessionDetail);
  mocks.workingTreeDiff.mockResolvedValue({
    patch: '',
    truncated: false,
    workspace: {
      projectPath: '/tmp/project',
      worktreePath: '/tmp/state/worktrees/test',
      branch: 'hurrdurr/session-test',
      archived: false,
    },
  });
  mocks.cleanupSessions.mockReset();
  mocks.subscribe.mockReset().mockReturnValue(vi.fn());
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('App desktop workspace', () => {
  it('restores a deep-linked session beside the sidebar and session diff', async () => {
    setDesktop(true);
    window.history.replaceState({}, '', '/?session=live%3At99');

    render(<App />);

    expect(await screen.findByRole('region', { name: 'Session transcript' })).toBeTruthy();
    const sidebar = screen.getByRole('complementary', { name: 'Sessions' });
    expect(within(sidebar).getByText('Refresh test')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Session changes' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Message Pi' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Back to sessions' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Session content' })).toBeNull();
    await waitFor(() => expect(mocks.workingTreeDiff).toHaveBeenCalledWith(liveSession));
  });

  it('shows an empty detail pane until a session is selected', async () => {
    setDesktop(true);
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Select a session' })).toBeTruthy();
    expect(screen.getByRole('complementary', { name: 'Sessions' })).toBeTruthy();
    expect(mocks.liveDetail).not.toHaveBeenCalled();
    expect(mocks.workingTreeDiff).not.toHaveBeenCalled();
  });

  it('restores in-memory drafts when switching between sessions', async () => {
    const otherSession: SessionSummary = {
      ...liveSession,
      id: 'live:t100',
      paneId: 't100',
      path: '/tmp/other-session.jsonl',
      name: 'Other session',
    };
    mocks.bootstrap.mockResolvedValue({
      ...bootstrapData,
      liveSessions: [liveSession, otherSession],
    });
    setDesktop(true);
    render(<App />);
    const sidebar = await screen.findByRole('complementary', { name: 'Sessions' });

    fireEvent.click(within(sidebar).getByText('Refresh test'));
    const input = (await screen.findByRole('textbox', {
      name: 'Message Pi',
    })) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Preserve this draft' } });

    fireEvent.click(within(sidebar).getByText('Other session'));
    expect((screen.getByRole('textbox', { name: 'Message Pi' }) as HTMLTextAreaElement).value).toBe(
      '',
    );

    fireEvent.click(within(sidebar).getByText('Refresh test'));
    expect((screen.getByRole('textbox', { name: 'Message Pi' }) as HTMLTextAreaElement).value).toBe(
      'Preserve this draft',
    );
  });
});

describe('App settings', () => {
  it('opens settings from the header and saves Pi defaults', async () => {
    mocks.models.mockResolvedValue({
      models: [
        { provider: 'openrouter', id: '~deepseek/deepseek-flash-latest' },
        { provider: 'openrouter', id: '~anthropic/claude-sonnet-latest' },
      ],
    });
    mocks.settings.mockResolvedValue({
      defaults: {
        model: 'openrouter/~deepseek/deepseek-flash-latest',
        thinkingLevel: 'medium',
      },
      info: { entries: [] },
    });
    mocks.updateSettings.mockResolvedValue({
      defaults: {
        model: 'openrouter/~anthropic/claude-sonnet-latest',
        thinkingLevel: 'high',
      },
      info: { entries: [] },
    });
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    const modelInput = (await screen.findByLabelText(/^Default model/)) as HTMLInputElement;
    await waitFor(() =>
      expect(modelInput.value).toBe('openrouter/~deepseek/deepseek-flash-latest'),
    );
    fireEvent.change(modelInput, {
      target: { value: 'openrouter/~anthropic/claude-sonnet-latest' },
    });
    fireEvent.change(screen.getByLabelText(/^Default effort/), { target: { value: 'high' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith({
        defaultModel: 'openrouter/~anthropic/claude-sonnet-latest',
        defaultThinkingLevel: 'high',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('edits subagent settings in Settings and saves defaults plus a minimal subagents patch', async () => {
    mocks.settings.mockResolvedValue({
      defaults: { model: null, thinkingLevel: null },
      info: {
        subagents: {
          defaultModel: 'anthropic/claude-sonnet-5',
          defaultProvider: 'openrouter',
          defaultThinking: false,
          maxThinking: 'xhigh',
          disableThinking: false,
          overrides: [
            {
              agent: 'reviewer',
              model: 'anthropic/claude-sonnet-5',
              defaultProvider: 'openrouter',
              thinking: false,
              extra: [{ key: 'disabled', value: true }],
            },
          ],
          extra: [{ key: 'modelScope', value: 'all' }],
        },
        entries: [{ key: 'theme', value: 'dark' }],
      },
    });
    mocks.updateSettings.mockResolvedValue({
      defaults: { model: null, thinkingLevel: null },
      info: {
        subagents: {
          defaultModel: 'anthropic/claude-sonnet-5',
          defaultProvider: 'anthropic',
          defaultThinking: false,
          maxThinking: 'xhigh',
          disableThinking: false,
          overrides: [
            {
              agent: 'reviewer',
              model: 'anthropic/claude-sonnet-5',
              defaultProvider: 'openrouter',
              thinking: 'low',
              extra: [{ key: 'disabled', value: true }],
            },
          ],
          extra: [{ key: 'modelScope', value: 'all' }],
        },
        entries: [{ key: 'theme', value: 'dark' }],
      },
    });
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    const subagentsSummary = await screen.findByText('Subagents');
    const subagentsDetails = subagentsSummary.closest('details') as HTMLDetailsElement | null;
    expect(subagentsDetails).not.toBeNull();
    expect(subagentsDetails?.open).toBe(false);
    fireEvent.click(subagentsSummary);
    expect(subagentsDetails?.open).toBe(true);
    expect(screen.getByText('reviewer')).toBeTruthy();
    expect(screen.getByText('disabled')).toBeTruthy();
    expect(screen.getByText('Other Pi settings (1)')).toBeTruthy();
    expect((screen.getByLabelText(/^Thinking for reviewer/) as HTMLSelectElement).value).toBe(
      'false',
    );

    fireEvent.change(screen.getByLabelText(/^Subagent default provider/), {
      target: { value: 'anthropic' },
    });
    fireEvent.change(screen.getByLabelText(/^Thinking for reviewer/), {
      target: { value: 'low' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith({
        defaultModel: null,
        defaultThinkingLevel: null,
        subagents: {
          defaultProvider: 'anthropic',
          overrides: [{ agent: 'reviewer', thinking: 'low' }],
        },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('tolerates a stale PUT response that omits info', async () => {
    mocks.settings.mockResolvedValue({
      defaults: { model: null, thinkingLevel: null },
      info: {
        subagents: {
          defaultModel: null,
          defaultProvider: null,
          defaultThinking: null,
          maxThinking: null,
          disableThinking: false,
          overrides: [],
          extra: [],
        },
        entries: [],
      },
    });
    mocks.updateSettings.mockResolvedValue({
      defaults: { model: null, thinkingLevel: null },
    });
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    fireEvent.click(await screen.findByText('Subagents'));
    fireEvent.change(await screen.findByLabelText(/^Subagent default provider/), {
      target: { value: 'openrouter' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith({
        defaultModel: null,
        defaultThinkingLevel: null,
        subagents: { defaultProvider: 'openrouter' },
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('opens and saves when a stale server response omits info', async () => {
    mocks.settings.mockResolvedValue({
      defaults: {
        model: 'openrouter/~deepseek/deepseek-flash-latest',
        thinkingLevel: 'medium',
      },
    });
    mocks.updateSettings.mockResolvedValue({
      defaults: {
        model: 'openrouter/~anthropic/claude-sonnet-latest',
        thinkingLevel: 'high',
      },
    });
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Settings' }));
    const modelInput = (await screen.findByLabelText(/^Default model/)) as HTMLInputElement;
    await waitFor(() =>
      expect(modelInput.value).toBe('openrouter/~deepseek/deepseek-flash-latest'),
    );
    expect(screen.queryByText('Subagents')).toBeNull();
    expect(screen.queryByText(/Other Pi settings/)).toBeNull();
    fireEvent.change(modelInput, {
      target: { value: 'openrouter/~anthropic/claude-sonnet-latest' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() =>
      expect(mocks.updateSettings).toHaveBeenCalledWith({
        defaultModel: 'openrouter/~anthropic/claude-sonnet-latest',
        defaultThinkingLevel: 'medium',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('App history pane workspaces', () => {
  it('archives a workspace from the history card and refreshes the list', async () => {
    const historicalSession: SessionSummary = {
      ...liveSession,
      id: 'history:archive-me',
      kind: 'history',
      paneId: undefined,
      workspace: { archived: false },
    };
    mocks.bootstrap.mockResolvedValue({
      ...bootstrapData,
      liveSessions: [],
      historicalSessions: [historicalSession],
    });
    mocks.archiveWorkspace.mockResolvedValue({
      workspace: {
        projectPath: '/tmp/project',
        worktreePath: '/tmp/state/worktrees/test',
        branch: 'hurrdurr/session-test',
        archived: true,
      },
    });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: /History/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Archive workspace' }));

    await waitFor(() => expect(mocks.archiveWorkspace).toHaveBeenCalledWith(historicalSession));
    // Bootstrap is re-read so the card can drop its archive control.
    await waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledTimes(2));
    confirm.mockRestore();
  });

  it('deletes a conversation from the history card and refreshes the list', async () => {
    const historicalSession: SessionSummary = {
      ...liveSession,
      id: 'history:delete-me',
      kind: 'history',
      paneId: undefined,
      workspace: { archived: false },
    };
    mocks.bootstrap
      .mockReset()
      .mockResolvedValueOnce({
        ...bootstrapData,
        liveSessions: [],
        historicalSessions: [historicalSession],
      })
      .mockResolvedValue({ ...bootstrapData, liveSessions: [], historicalSessions: [] });
    mocks.deleteSession.mockResolvedValue({ ok: true });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: /History/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete session' }));

    await waitFor(() => expect(mocks.deleteSession).toHaveBeenCalledWith(historicalSession, false));
    // Bootstrap is re-read and the deleted conversation is gone from the history list.
    await waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('Refresh test')).toBeNull());
    confirm.mockRestore();
  });
});

describe('App history cleanup', () => {
  const oldModified = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString();

  function oldHistoricalSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
    return {
      ...liveSession,
      id: 'history:old-session',
      kind: 'history',
      paneId: undefined,
      path: '/tmp/old-session.jsonl',
      name: 'Old session',
      modified: oldModified,
      ...overrides,
    };
  }

  it('opens cleanup from History, deletes selected sessions, and updates the list and count', async () => {
    const historical = oldHistoricalSession();
    mocks.bootstrap
      .mockReset()
      .mockResolvedValueOnce({
        ...bootstrapData,
        liveSessions: [],
        historicalSessions: [historical],
      })
      .mockResolvedValue({ ...bootstrapData, liveSessions: [], historicalSessions: [] });
    mocks.cleanupSessions.mockResolvedValue({ deleted: [historical.path], skipped: [] });
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: /History/ }));
    expect(screen.getByRole('button', { name: /History/ }).textContent).toContain('1');
    fireEvent.click(screen.getByRole('button', { name: 'Clean up old sessions' }));

    const dialog = await screen.findByRole('dialog', { name: 'Clean up old sessions' });
    expect(
      (within(dialog).getByRole('checkbox', { name: 'Select Old session' }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete 1 session' }));

    await waitFor(() =>
      expect(mocks.cleanupSessions).toHaveBeenCalledWith([historical.path], false),
    );
    await waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledTimes(2));
    expect(await within(dialog).findByText('Deleted 1 session.')).toBeTruthy();
    expect(screen.queryByText('Old session')).toBeNull();
    expect(screen.getByRole('button', { name: /History/ }).textContent).toContain('0');
  });

  it('clears a selected historical session that cleanup deleted', async () => {
    const historical = oldHistoricalSession({
      id: 'history:selected-old',
      path: '/tmp/selected-old.jsonl',
      name: 'Selected old session',
    });
    mocks.bootstrap
      .mockReset()
      .mockResolvedValueOnce({
        ...bootstrapData,
        liveSessions: [],
        historicalSessions: [historical],
      })
      .mockResolvedValue({ ...bootstrapData, liveSessions: [], historicalSessions: [] });
    mocks.cleanupSessions.mockResolvedValue({ deleted: [historical.path], skipped: [] });
    setDesktop(true);
    window.history.replaceState({}, '', '/?session=history%3Aselected-old');
    render(<App />);

    expect(await screen.findByRole('region', { name: 'Session transcript' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /History/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Clean up old sessions' }));

    const dialog = await screen.findByRole('dialog', { name: 'Clean up old sessions' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete 1 session' }));

    await waitFor(() =>
      expect(mocks.cleanupSessions).toHaveBeenCalledWith([historical.path], false),
    );
    await waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('heading', { name: 'Select a session' })).toBeTruthy();
    expect(new URL(window.location.href).searchParams.has('session')).toBe(false);
    expect(screen.queryByText('Selected old session')).toBeNull();
  });

  it('retries skipped unmerged commits with discard after the second confirmation', async () => {
    const historical = oldHistoricalSession();
    const historyData = {
      ...bootstrapData,
      liveSessions: [],
      historicalSessions: [historical],
    };
    mocks.bootstrap
      .mockReset()
      .mockResolvedValueOnce(historyData)
      .mockResolvedValueOnce(historyData)
      .mockResolvedValue({ ...bootstrapData, liveSessions: [], historicalSessions: [] });
    mocks.cleanupSessions
      .mockResolvedValueOnce({
        deleted: [],
        skipped: [
          {
            path: historical.path,
            code: 'unmerged_session_changes',
            message: 'Workspace branch has unmerged commits.',
          },
        ],
      })
      .mockResolvedValueOnce({ deleted: [historical.path], skipped: [] });
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: /History/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Clean up old sessions' }));
    const dialog = await screen.findByRole('dialog', { name: 'Clean up old sessions' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete 1 session' }));

    await waitFor(() =>
      expect(mocks.cleanupSessions).toHaveBeenCalledWith([historical.path], false),
    );
    const discard = await within(dialog).findByRole('button', {
      name: 'Delete and discard unmerged commits',
    });
    expect(within(dialog).getByText('Workspace branch has unmerged commits.')).toBeTruthy();
    fireEvent.click(discard);

    await waitFor(() =>
      expect(mocks.cleanupSessions).toHaveBeenLastCalledWith([historical.path], true),
    );
    await waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledTimes(3));
    expect(await within(dialog).findByText('Deleted 1 session.')).toBeTruthy();
    expect(screen.queryByText('Old session')).toBeNull();
  });

  it('reports a refresh failure after cleanup separately from the deletion outcome', async () => {
    const historical = oldHistoricalSession();
    mocks.bootstrap
      .mockReset()
      .mockResolvedValueOnce({
        ...bootstrapData,
        liveSessions: [],
        historicalSessions: [historical],
      })
      .mockRejectedValue(new Error('refresh unavailable'));
    mocks.cleanupSessions.mockResolvedValue({ deleted: [historical.path], skipped: [] });
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: /History/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Clean up old sessions' }));
    const dialog = await screen.findByRole('dialog', { name: 'Clean up old sessions' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete 1 session' }));

    expect(await within(dialog).findByText('Deleted 1 session.')).toBeTruthy();
    expect((await screen.findByRole('alert')).textContent).toContain('refresh unavailable');
  });
});

describe('App live refresh traffic', () => {
  interface StreamHandlers {
    onSessionsChanged: () => void;
    onTranscriptChanged: (path: string) => void;
  }

  function streamHandlers(): StreamHandlers {
    const call = mocks.subscribe.mock.calls.at(-1);
    expect(call).toBeDefined();
    return {
      onSessionsChanged: call![0] as () => void,
      onTranscriptChanged: call![1] as (path: string) => void,
    };
  }

  async function settle(ms: number): Promise<void> {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    });
  }

  it('collapses a burst of transcript writes into one transcript read', async () => {
    window.history.replaceState({}, '', '/?session=live%3At99');
    render(<App />);
    expect(await screen.findByRole('button', { name: 'End session' })).toBeTruthy();
    expect(mocks.liveDetail).toHaveBeenCalledTimes(1);
    const { onTranscriptChanged } = streamHandlers();

    // Pi appends continuously while it works; every append wakes the watcher.
    for (let index = 0; index < 25; index += 1) onTranscriptChanged('/tmp/session.jsonl');
    await settle(500);

    expect(mocks.liveDetail).toHaveBeenCalledTimes(2);
  });

  it('does not re-read the transcript when another session writes', async () => {
    window.history.replaceState({}, '', '/?session=live%3At99');
    render(<App />);
    expect(await screen.findByRole('button', { name: 'End session' })).toBeTruthy();
    const { onTranscriptChanged } = streamHandlers();

    onTranscriptChanged('/tmp/some-other-session.jsonl');
    await settle(400);

    expect(mocks.liveDetail).toHaveBeenCalledTimes(1);
    // The session list still refreshes so names and statuses stay current.
    expect(mocks.bootstrap).toHaveBeenCalledTimes(2);
  });

  it('leaves the transcript alone when a session poll reports nothing new', async () => {
    window.history.replaceState({}, '', '/?session=live%3At99');
    render(<App />);
    expect(await screen.findByRole('button', { name: 'End session' })).toBeTruthy();
    const { onSessionsChanged } = streamHandlers();

    onSessionsChanged();
    await settle(300);

    expect(mocks.bootstrap).toHaveBeenCalledTimes(2);
    expect(mocks.liveDetail).toHaveBeenCalledTimes(1);
  });

  it('re-reads the transcript while detached subagent work is active', async () => {
    const activeData: BootstrapData = {
      ...bootstrapData,
      liveSessions: [{ ...liveSession, asyncRuns: { active: 1 } }],
    };
    mocks.bootstrap.mockResolvedValue(activeData);
    window.history.replaceState({}, '', '/?session=live%3At99');
    render(<App />);
    expect(await screen.findByRole('button', { name: 'End session' })).toBeTruthy();
    expect(mocks.liveDetail).toHaveBeenCalledTimes(1);
    const { onSessionsChanged } = streamHandlers();

    onSessionsChanged();
    await settle(300);

    // The summary signature is unchanged, but step-level progress lives in run-state
    // artifacts outside the transcript, so the detail must still refresh.
    expect(mocks.bootstrap).toHaveBeenCalledTimes(2);
    expect(mocks.liveDetail).toHaveBeenCalledTimes(2);
  });

  it('re-reads the transcript when the selected session settles', async () => {
    window.history.replaceState({}, '', '/?session=live%3At99');
    render(<App />);
    expect(await screen.findByRole('button', { name: 'End session' })).toBeTruthy();
    const { onSessionsChanged } = streamHandlers();
    // The composer only accepts a prompt while the session is idle, done, or failed.
    mocks.bootstrap.mockResolvedValue({
      ...bootstrapData,
      liveSessions: [{ ...liveSession, status: 'working' }],
    });

    onSessionsChanged();
    await settle(300);

    // The status is part of what the view renders around the transcript, so it refreshes.
    expect(mocks.liveDetail).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole('status', { name: 'Pi is working' })).toBeTruthy();
  });

  it('aborts a transcript request that a newer one supersedes', async () => {
    window.history.replaceState({}, '', '/?session=live%3At99');
    render(<App />);
    expect(await screen.findByRole('button', { name: 'End session' })).toBeTruthy();
    const { onTranscriptChanged } = streamHandlers();

    const signals: (AbortSignal | undefined)[] = [];
    mocks.liveDetail.mockImplementationOnce(
      (_session: SessionSummary, signal?: AbortSignal) =>
        new Promise<SessionDetail>(() => {
          signals.push(signal);
        }),
    );

    onTranscriptChanged('/tmp/session.jsonl');
    await settle(500);
    expect(signals).toHaveLength(1);

    // An explicit refresh supersedes the pending read instead of racing it.
    fireEvent.click(screen.getByRole('button', { name: /Refresh test/ }));
    await settle(100);

    expect(signals[0]?.aborted).toBe(true);
    expect(mocks.liveDetail).toHaveBeenCalledTimes(3);
  });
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

  it('names Tailscale when the first load cannot reach the server', async () => {
    mocks.bootstrap.mockRejectedValue(new ApiError('unused', 'server_unreachable', 0));

    render(<App />);

    expect(await screen.findByText(/not connected to Tailscale/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.queryByText('Failed to fetch')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a tailnet notice while live updates are disconnected', async () => {
    let onConnectionChange: ((connected: boolean) => void) | undefined;
    mocks.subscribe.mockImplementation(
      (
        _sessions: () => void,
        _transcript: (path: string) => void,
        connected?: (value: boolean) => void,
      ) => {
        onConnectionChange = connected;
        return vi.fn();
      },
    );

    render(<App />);
    expect(await screen.findByText('Refresh test')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();

    vi.useFakeTimers();
    try {
      // A brief stream reconnect must not flash the notice.
      act(() => onConnectionChange!(false));
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(screen.queryByRole('alert')).toBeNull();

      act(() => {
        vi.advanceTimersByTime(5000);
      });
      const banner = screen.getByRole('alert');
      expect(banner.textContent).toMatch(/Tailscale/i);

      await act(async () => {
        fireEvent.click(within(banner).getByRole('button', { name: 'Retry' }));
      });
      expect(mocks.bootstrap).toHaveBeenCalledTimes(2);

      act(() => onConnectionChange!(true));
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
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

describe('App live status refresh', () => {
  const workingData: BootstrapData = {
    ...bootstrapData,
    liveSessions: [{ ...liveSession, status: 'working' }],
  };
  const doneData: BootstrapData = {
    ...bootstrapData,
    liveSessions: [{ ...liveSession, status: 'done' }],
  };

  it('re-reads session status when the event stream opens again', async () => {
    let onOpen: (() => void) | undefined;
    mocks.subscribe.mockImplementation(
      (
        _sessions: () => void,
        _transcript: (path: string) => void,
        _connection?: (connected: boolean) => void,
        open?: () => void,
      ) => {
        onOpen = open;
        return vi.fn();
      },
    );
    mocks.bootstrap.mockResolvedValueOnce(workingData).mockResolvedValue(doneData);

    render(<App />);
    expect(await screen.findByText('Working')).toBeTruthy();

    // A reconnect after the page was suspended re-baselines silently on the server, so
    // the client has to fetch the state it missed.
    await act(async () => onOpen?.());

    expect(await screen.findByText('Done')).toBeTruthy();
  });

  it('re-reads session status when the page becomes visible again', async () => {
    mocks.bootstrap.mockResolvedValueOnce(workingData).mockResolvedValue(doneData);

    render(<App />);
    expect(await screen.findByText('Working')).toBeTruthy();

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(await screen.findByText('Done')).toBeTruthy();
  });

  it('retries the resume refresh while the tailnet reconnects', async () => {
    vi.useFakeTimers();
    try {
      mocks.bootstrap
        .mockResolvedValueOnce(bootstrapData)
        .mockRejectedValueOnce(new ApiError('off the tailnet', 'server_unreachable', 0))
        .mockResolvedValue(doneData);

      render(<App />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText('Refresh test')).toBeTruthy();

      // A phone can become visible before Tailscale is back; one failed read must not
      // leave the frozen list on screen until the user taps Retry.
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });

      expect(screen.getByText('Done')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('App freshness after a sleep', () => {
  const doneData: BootstrapData = {
    ...bootstrapData,
    liveSessions: [{ ...liveSession, status: 'done' }],
  };

  it('hides a list it can no longer vouch for until the resume read lands', async () => {
    vi.useFakeTimers();
    try {
      let release: (data: BootstrapData) => void = () => undefined;
      mocks.bootstrap.mockResolvedValueOnce(bootstrapData).mockImplementationOnce(
        () =>
          new Promise<BootstrapData>((resolve) => {
            release = resolve;
          }),
      );

      render(<App />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText('Refresh test')).toBeTruthy();

      // The page sat in the background long enough that any session in the frozen list may
      // have ended. The stale list must not be visible while the read is in flight.
      vi.setSystemTime(Date.now() + 10 * 60_000);
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });

      expect(screen.queryByText('Refresh test')).toBeNull();
      expect(screen.getByText(/Checking your sessions/)).toBeTruthy();

      await act(async () => {
        release(doneData);
        await vi.advanceTimersByTimeAsync(0);
      });
      // `findBy*` cannot poll while timers are fake, so the assertion follows the advance.
      expect(screen.getByText('Done')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never shows the frozen list when the resume read reports no connection', async () => {
    vi.useFakeTimers();
    try {
      mocks.bootstrap
        .mockResolvedValueOnce(bootstrapData)
        .mockRejectedValueOnce(new ApiError('off the tailnet', 'server_unreachable', 0))
        .mockResolvedValue(doneData);

      render(<App />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });

      // Sessions that ended while the page was asleep must not linger behind a banner.
      expect(screen.queryByText('Refresh test')).toBeNull();
      expect(screen.getByText(/Tailscale/)).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(screen.getByText('Done')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-reads state when the page runs long without a change event', async () => {
    vi.useFakeTimers();
    try {
      mocks.bootstrap.mockResolvedValueOnce(bootstrapData).mockResolvedValue(doneData);

      render(<App />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByText('Refresh test')).toBeTruthy();

      // Some Android builds restore the activity without a visibility change, so the
      // watchdog has to catch state that has gone stale while the page stayed visible.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });

      expect(screen.getByText('Done')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('App resumed selection', () => {
  it('follows a live session into History when its pane ended while suspended', async () => {
    window.history.replaceState({}, '', '/?session=live%3At99');
    mocks.bootstrap.mockResolvedValueOnce(bootstrapData).mockResolvedValue({
      ...bootstrapData,
      liveSessions: [],
      historicalSessions: [endedSession],
    });
    mocks.historyDetail.mockResolvedValue({ ...sessionDetail, summary: endedSession });

    render(<App />);
    expect(await screen.findByRole('button', { name: 'End session' })).toBeTruthy();

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(await screen.findByRole('button', { name: 'Resume' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'End session' })).toBeNull();
    expect(mocks.historyDetail).toHaveBeenCalledWith('/tmp/session.jsonl', expect.anything());
  });

  it('returns to the session list when the selected session no longer exists', async () => {
    window.history.replaceState({}, '', '/?session=live%3At99');
    mocks.bootstrap.mockResolvedValueOnce(bootstrapData).mockResolvedValue({
      ...bootstrapData,
      liveSessions: [],
    });

    render(<App />);
    expect(await screen.findByRole('button', { name: 'End session' })).toBeTruthy();

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(await screen.findByRole('button', { name: 'New Session' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'End session' })).toBeNull();
    expect(new URL(window.location.href).searchParams.get('session')).toBeNull();
  });

  it('ignores an older bootstrap reply that would drop the selection', async () => {
    window.history.replaceState({}, '', '/?session=live%3At99');
    const fresh: BootstrapData = { ...bootstrapData, serverTime: '2026-01-01T00:00:10.000Z' };
    const stale: BootstrapData = {
      ...bootstrapData,
      liveSessions: [],
      serverTime: '2026-01-01T00:00:05.000Z',
    };
    mocks.bootstrap.mockResolvedValueOnce(fresh).mockResolvedValue(stale);

    render(<App />);
    expect(await screen.findByRole('button', { name: 'End session' })).toBeTruthy();

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledTimes(2));

    expect(screen.getByRole('button', { name: 'End session' })).toBeTruthy();
    expect(new URL(window.location.href).searchParams.get('session')).toBe('live:t99');
  });
});

describe('App repository creation', () => {
  it('creates a repository from the New Session dialog and selects it', async () => {
    const project = { name: 'new-repo', path: '/tmp/new-repo' };
    mocks.createRepository.mockResolvedValue({ ok: true, project });
    mocks.bootstrap
      .mockResolvedValueOnce(bootstrapData)
      .mockResolvedValue({ ...bootstrapData, projects: [project] });

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'New Session' }));
    fireEvent.click(screen.getByRole('button', { name: 'New repository' }));
    fireEvent.change(screen.getByLabelText('Repository name'), {
      target: { value: 'new-repo' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create repository' }));

    await waitFor(() =>
      expect(mocks.createRepository).toHaveBeenCalledWith({
        name: 'new-repo',
        visibility: 'private',
      }),
    );
    await waitFor(() =>
      expect((screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement).value).toBe(
        '/tmp/new-repo',
      ),
    );
  });

  it('loads the project catalog and creates a session from a selected command', async () => {
    const project = { name: 'Alpha', path: '/tmp/alpha' };
    const commands = [
      {
        name: 'review',
        description: 'Review staged changes',
        argumentHint: '[focus]',
        source: 'prompt' as const,
        policy: 'run' as const,
      },
    ];
    mocks.bootstrap.mockResolvedValue({ ...bootstrapData, projects: [project] });
    mocks.projectCommands.mockResolvedValue({ commands });
    mocks.create.mockResolvedValue({ ok: true, paneId: 't100' });

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'New Session' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    await waitFor(() => expect(mocks.projectCommands).toHaveBeenCalledWith('/tmp/alpha'));

    const prompt = screen.getByLabelText(/^Initial prompt/);
    fireEvent.change(prompt, { target: { value: '/' } });
    fireEvent.click(await screen.findByRole('option', { name: /\/review/ }));
    fireEvent.change(prompt, { target: { value: '/review focus' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));

    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledWith({
        cwd: '/tmp/alpha',
        initialCommand: { name: 'review', argument: 'focus' },
      }),
    );
  });
});

describe('App session notifications', () => {
  function stubNotification(permission: NotificationPermission) {
    const sent: { title: string; options: NotificationOptions }[] = [];
    class FakeNotification {
      static permission = permission;
      static requestPermission = vi.fn();
      onclick: ((event: Event) => void) | null = null;
      constructor(
        public title: string,
        public options: NotificationOptions = {},
      ) {
        sent.push({ title, options });
      }
      close = vi.fn();
    }
    vi.stubGlobal('Notification', FakeNotification);
    return sent;
  }

  function notice(sessionId: string) {
    return {
      sessionId,
      title: 'Refresh test',
      body: 'Finished this turn. Open Hurrdurr to read the response.',
      tag: `hurrdurr-session-${sessionId}`,
      requireInteraction: false,
    };
  }

  // Detection happens on the backend; the page only decides what to do when the worker
  // forwards a notice because a window is focused.
  function stubServiceWorker(): EventTarget {
    const worker = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
    return worker;
  }

  async function forward(worker: EventTarget, payload: unknown): Promise<void> {
    await act(async () => {
      worker.dispatchEvent(new MessageEvent('message', { data: payload }));
    });
  }

  afterEach(() => {
    delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
  });

  it('notifies when the worker forwards a finished session the user is elsewhere from', async () => {
    const sent = stubNotification('granted');
    const worker = stubServiceWorker();
    render(<App />);
    await screen.findByText('Refresh test');

    await forward(worker, { type: 'hurrdurr:push', notice: notice('live:t99') });

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.title).toBe('Refresh test');
    expect(sent[0]?.options.body).toBe('Finished this turn. Open Hurrdurr to read the response.');
    expect(sent[0]?.options.data).toEqual({ sessionId: 'live:t99' });
  });

  it('stays quiet for the session already on screen', async () => {
    const sent = stubNotification('granted');
    const worker = stubServiceWorker();
    window.history.replaceState({}, '', '/?session=live%3At99');

    render(<App />);
    await screen.findByRole('button', { name: 'Back to sessions' });

    await forward(worker, { type: 'hurrdurr:push', notice: notice('live:t99') });

    expect(sent).toHaveLength(0);
  });

  it('opens the session a notification click asks for', async () => {
    stubNotification('granted');
    render(<App />);
    await screen.findByText('Refresh test');

    await act(async () => {
      requestOpenSession('live:t99');
    });

    expect(await screen.findByRole('button', { name: 'Back to sessions' })).toBeTruthy();
    expect(new URL(window.location.href).searchParams.get('session')).toBe('live:t99');
  });
});

describe('App notification messages from the service worker', () => {
  it('opens the session the worker asks for', async () => {
    const worker = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker });
    try {
      render(<App />);
      await screen.findByText('Refresh test');

      await act(async () => {
        worker.dispatchEvent(
          new MessageEvent('message', {
            data: { type: 'hurrdurr:open-session', sessionId: 'live:t99' },
          }),
        );
      });

      expect(await screen.findByRole('button', { name: 'Back to sessions' })).toBeTruthy();
      expect(new URL(window.location.href).searchParams.get('session')).toBe('live:t99');
    } finally {
      delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
    }
  });
});
