import type { SessionSummary } from '../shared/types';
import { api, ApiError } from './api';

/**
 * Outcome of a confirmed workspace archival. `cancelled` covers the user dismissing either
 * confirmation, so callers can skip their refresh instead of reporting a phantom failure.
 */
export type ArchiveOutcome = 'archived' | 'cancelled';

/** Outcome of a confirmed session deletion, mirroring `ArchiveOutcome`. */
export type DeleteOutcome = 'deleted' | 'cancelled';

/**
 * Archives a historical session workspace, keeping its branch but removing the worktree.
 *
 * Ignored files (dependency trees, build output, local env files) vanish with the worktree, so
 * the backend refuses the first attempt with `workspace_ignored_files` rather than dropping them
 * silently. That refusal becomes a second confirmation instead of a dead end, which is what
 * previously made every worktree that had run a build impossible to archive.
 */
export async function archiveWorkspaceWithConfirm(
  session: SessionSummary,
  confirm: (message: string) => boolean = window.confirm,
): Promise<ArchiveOutcome> {
  const first = confirm(
    `Archive the workspace for “${session.name}”? Its worktree will be removed, but its branch and committed changes will be retained.`,
  );
  if (!first) return 'cancelled';
  try {
    await api.archiveWorkspace(session);
    return 'archived';
  } catch (cause) {
    if (!(cause instanceof ApiError) || cause.code !== 'workspace_ignored_files') throw cause;
    const again = confirm(
      `${cause.message}\n\nArchive anyway and discard those ignored files? Committed work stays on the session branch.`,
    );
    if (!again) return 'cancelled';
    await api.archiveWorkspace(session, true);
    return 'archived';
  }
}

/**
 * Permanently deletes a historical session: the Pi conversation and, when present, its managed
 * Git workspace. The session therefore disappears from history instead of lingering.
 *
 * The backend refuses to delete a branch with unmerged commits, so that refusal becomes a
 * second explicit confirmation instead of a dead end. Both card and detail views share this
 * flow so the wording and the discard escalation cannot drift apart.
 */
export async function deleteSessionWithConfirm(
  session: SessionSummary,
  confirm: (message: string) => boolean = window.confirm,
): Promise<DeleteOutcome> {
  const workspaceNote = session.workspace
    ? ' Its Git worktree and session branch will be removed too.'
    : '';
  const first = confirm(
    `Permanently delete “${session.name}”? The Pi conversation will be removed${workspaceNote} This cannot be undone.`,
  );
  if (!first) return 'cancelled';
  try {
    await api.deleteSession(session, false);
    return 'deleted';
  } catch (cause) {
    if (!(cause instanceof ApiError) || cause.code !== 'unmerged_session_changes') throw cause;
    const again = confirm(
      'This session has unmerged commits. Delete the conversation and permanently discard those commits?',
    );
    if (!again) return 'cancelled';
    await api.deleteSession(session, true);
    return 'deleted';
  }
}
