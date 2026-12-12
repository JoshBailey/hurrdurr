import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionSummary } from '../shared/types';
import { ApiError } from './api';
import { archiveWorkspaceWithConfirm, deleteSessionWithConfirm } from './workspace-actions';

const mocks = vi.hoisted(() => ({ archiveWorkspace: vi.fn(), deleteSession: vi.fn() }));
vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return {
    ApiError: actual.ApiError,
    api: { archiveWorkspace: mocks.archiveWorkspace, deleteSession: mocks.deleteSession },
  };
});

const session: SessionSummary = {
  id: 'history:one',
  kind: 'history',
  path: '/tmp/sessions/one.jsonl',
  name: 'Session one',
  cwd: '/tmp/projects/alpha',
  preview: '',
  messageCount: 1,
  modified: '2026-01-01T00:00:00.000Z',
  workspace: { archived: false },
};

beforeEach(() => {
  mocks.archiveWorkspace.mockReset();
  mocks.deleteSession.mockReset();
});

describe('archiveWorkspaceWithConfirm', () => {
  it('archives once the first confirmation is accepted', async () => {
    mocks.archiveWorkspace.mockResolvedValue({ workspace: {} });
    const confirm = vi.fn().mockReturnValue(true);

    await expect(archiveWorkspaceWithConfirm(session, confirm)).resolves.toBe('archived');
    expect(mocks.archiveWorkspace).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the first confirmation is declined', async () => {
    const confirm = vi.fn().mockReturnValue(false);

    await expect(archiveWorkspaceWithConfirm(session, confirm)).resolves.toBe('cancelled');
    expect(mocks.archiveWorkspace).not.toHaveBeenCalled();
  });

  it('repeats the archive with discarded ignored files after the second confirmation', async () => {
    mocks.archiveWorkspace
      .mockRejectedValueOnce(
        new ApiError(
          'Archiving discards ignored files: node_modules.',
          'workspace_ignored_files',
          409,
        ),
      )
      .mockResolvedValueOnce({ workspace: {} });
    const confirm = vi.fn().mockReturnValue(true);

    await expect(archiveWorkspaceWithConfirm(session, confirm)).resolves.toBe('archived');
    expect(mocks.archiveWorkspace).toHaveBeenNthCalledWith(1, session);
    expect(mocks.archiveWorkspace).toHaveBeenNthCalledWith(2, session, true);
    expect(confirm.mock.calls[1]?.[0]).toContain('node_modules');
  });

  it('keeps the worktree when the ignored-file confirmation is declined', async () => {
    mocks.archiveWorkspace.mockRejectedValueOnce(
      new ApiError('Archiving discards ignored files.', 'workspace_ignored_files', 409),
    );
    const confirm = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);

    await expect(archiveWorkspaceWithConfirm(session, confirm)).resolves.toBe('cancelled');
    expect(mocks.archiveWorkspace).toHaveBeenCalledTimes(1);
  });

  it('propagates unrelated failures', async () => {
    mocks.archiveWorkspace.mockRejectedValueOnce(
      new ApiError('Close the live session first.', 'workspace_active', 409),
    );
    const confirm = vi.fn().mockReturnValue(true);

    await expect(archiveWorkspaceWithConfirm(session, confirm)).rejects.toMatchObject({
      code: 'workspace_active',
    });
  });
});

describe('deleteSessionWithConfirm', () => {
  it('deletes once the first confirmation is accepted', async () => {
    mocks.deleteSession.mockResolvedValue({ ok: true });
    const confirm = vi.fn().mockReturnValue(true);

    await expect(deleteSessionWithConfirm(session, confirm)).resolves.toBe('deleted');
    expect(mocks.deleteSession).toHaveBeenCalledWith(session, false);
    expect(confirm).toHaveBeenCalledTimes(1);
    const warning = confirm.mock.calls[0]?.[0] as string;
    expect(warning).toContain('Pi conversation');
    expect(warning).toContain('Git worktree');
  });

  it('warns only about the conversation for a legacy session without a workspace', async () => {
    mocks.deleteSession.mockResolvedValue({ ok: true });
    const confirm = vi.fn().mockReturnValue(true);

    await expect(
      deleteSessionWithConfirm({ ...session, workspace: undefined }, confirm),
    ).resolves.toBe('deleted');
    const warning = confirm.mock.calls[0]?.[0] as string;
    expect(warning).toContain('Pi conversation');
    expect(warning).not.toContain('Git worktree');
  });

  it('does nothing when the first confirmation is declined', async () => {
    const confirm = vi.fn().mockReturnValue(false);

    await expect(deleteSessionWithConfirm(session, confirm)).resolves.toBe('cancelled');
    expect(mocks.deleteSession).not.toHaveBeenCalled();
  });

  it('repeats the delete with discarded unmerged commits after the second confirmation', async () => {
    mocks.deleteSession
      .mockRejectedValueOnce(new ApiError('Unmerged commits.', 'unmerged_session_changes', 409))
      .mockResolvedValueOnce({ ok: true });
    const confirm = vi.fn().mockReturnValue(true);

    await expect(deleteSessionWithConfirm(session, confirm)).resolves.toBe('deleted');
    expect(mocks.deleteSession).toHaveBeenNthCalledWith(1, session, false);
    expect(mocks.deleteSession).toHaveBeenNthCalledWith(2, session, true);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('keeps the workspace when the discard confirmation is declined', async () => {
    mocks.deleteSession.mockRejectedValueOnce(
      new ApiError('Unmerged commits.', 'unmerged_session_changes', 409),
    );
    const confirm = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);

    await expect(deleteSessionWithConfirm(session, confirm)).resolves.toBe('cancelled');
    expect(mocks.deleteSession).toHaveBeenCalledTimes(1);
  });

  it('propagates unrelated failures', async () => {
    mocks.deleteSession.mockRejectedValueOnce(
      new ApiError('Close the live session first.', 'session_active', 409),
    );

    await expect(
      deleteSessionWithConfirm(session, vi.fn().mockReturnValue(true)),
    ).rejects.toMatchObject({ code: 'session_active' });
  });
});
