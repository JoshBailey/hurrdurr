import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionSummary } from '../shared/types';
import { ApiError } from './api';
import { archiveWorkspaceWithConfirm } from './workspace-actions';

const mocks = vi.hoisted(() => ({ archiveWorkspace: vi.fn() }));
vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return { ApiError: actual.ApiError, api: { archiveWorkspace: mocks.archiveWorkspace } };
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
