import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionSummary } from '../shared/types';
import { ApiError } from './api';
import { archiveWorkspaceWithConfirm, deleteWorkspaceWithConfirm } from './workspace-actions';

const mocks = vi.hoisted(() => ({ archiveWorkspace: vi.fn(), deleteWorkspace: vi.fn() }));
vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return {
    ApiError: actual.ApiError,
    api: { archiveWorkspace: mocks.archiveWorkspace, deleteWorkspace: mocks.deleteWorkspace },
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
  mocks.deleteWorkspace.mockReset();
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

describe('deleteWorkspaceWithConfirm', () => {
  it('deletes once the first confirmation is accepted', async () => {
    mocks.deleteWorkspace.mockResolvedValue({ ok: true });
    const confirm = vi.fn().mockReturnValue(true);

    await expect(deleteWorkspaceWithConfirm(session, confirm)).resolves.toBe('deleted');
    expect(mocks.deleteWorkspace).toHaveBeenCalledWith(session, false);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the first confirmation is declined', async () => {
    const confirm = vi.fn().mockReturnValue(false);

    await expect(deleteWorkspaceWithConfirm(session, confirm)).resolves.toBe('cancelled');
    expect(mocks.deleteWorkspace).not.toHaveBeenCalled();
  });

  it('repeats the delete with discarded unmerged commits after the second confirmation', async () => {
    mocks.deleteWorkspace
      .mockRejectedValueOnce(new ApiError('Unmerged commits.', 'unmerged_session_changes', 409))
      .mockResolvedValueOnce({ ok: true });
    const confirm = vi.fn().mockReturnValue(true);

    await expect(deleteWorkspaceWithConfirm(session, confirm)).resolves.toBe('deleted');
    expect(mocks.deleteWorkspace).toHaveBeenNthCalledWith(1, session, false);
    expect(mocks.deleteWorkspace).toHaveBeenNthCalledWith(2, session, true);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('keeps the workspace when the discard confirmation is declined', async () => {
    mocks.deleteWorkspace.mockRejectedValueOnce(
      new ApiError('Unmerged commits.', 'unmerged_session_changes', 409),
    );
    const confirm = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);

    await expect(deleteWorkspaceWithConfirm(session, confirm)).resolves.toBe('cancelled');
    expect(mocks.deleteWorkspace).toHaveBeenCalledTimes(1);
  });

  it('propagates unrelated failures', async () => {
    mocks.deleteWorkspace.mockRejectedValueOnce(
      new ApiError('Close the live session first.', 'workspace_active', 409),
    );

    await expect(
      deleteWorkspaceWithConfirm(session, vi.fn().mockReturnValue(true)),
    ).rejects.toMatchObject({ code: 'workspace_active' });
  });
});
