import { useCallback, useEffect, useRef, useState } from 'react';

import type { SessionDiff, SessionSummary } from '../shared/types';
import { api, ApiError } from './api';
import { DiffPatch } from './DiffPatch';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Could not load session changes.';
}

function summarize(patch: string) {
  let files = 0;
  let additions = 0;
  let deletions = 0;
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) files += 1;
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }
  return { files, additions, deletions };
}

export function SessionDiffView({
  session,
  refreshRevision,
  onChanged,
  onDeleted,
}: {
  session: SessionSummary;
  refreshRevision: string;
  onChanged: () => Promise<void>;
  onDeleted: () => void;
}) {
  const [diff, setDiff] = useState<SessionDiff | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [errorCode, setErrorCode] = useState<string | undefined>(undefined);
  const requestId = useRef(0);
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError(undefined);
    setErrorCode(undefined);
    try {
      const next = await api.sessionDiff(sessionRef.current);
      if (requestId.current === id) setDiff(next);
    } catch (cause) {
      if (requestId.current === id) {
        setDiff(undefined);
        setError(errorMessage(cause));
        setErrorCode(cause instanceof ApiError ? cause.code : undefined);
      }
    } finally {
      if (requestId.current === id) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      requestId.current += 1;
    };
  }, [load, refreshRevision, session]);

  const archive = async () => {
    if (
      !window.confirm(
        `Archive the workspace for “${session.name}”? Its worktree will be removed, but its branch and committed changes will be retained.`,
      )
    ) {
      return;
    }
    setActionBusy(true);
    setError(undefined);
    setErrorCode(undefined);
    try {
      await api.archiveWorkspace(session);
      await onChanged();
      await load();
    } catch (cause) {
      setError(errorMessage(cause));
      setErrorCode(cause instanceof ApiError ? cause.code : undefined);
    } finally {
      setActionBusy(false);
    }
  };

  const remove = async () => {
    if (
      !window.confirm(
        `Permanently delete the workspace for “${session.name}”? The Pi conversation will be kept, but this Git workspace will be removed.`,
      )
    ) {
      return;
    }
    setActionBusy(true);
    setError(undefined);
    setErrorCode(undefined);
    try {
      try {
        await api.deleteWorkspace(session, false);
      } catch (cause) {
        if (!(cause instanceof ApiError) || cause.code !== 'unmerged_session_changes') throw cause;
        if (
          !window.confirm('This session has unmerged commits. Permanently discard those commits?')
        ) {
          return;
        }
        await api.deleteWorkspace(session, true);
      }
      onDeleted();
    } catch (cause) {
      setError(errorMessage(cause));
      setErrorCode(cause instanceof ApiError ? cause.code : undefined);
    } finally {
      setActionBusy(false);
    }
  };

  const stats = diff ? summarize(diff.patch) : undefined;
  const archived = diff?.workspace.archived;
  return (
    <section className="working-tree-view" aria-label="Session changes">
      <div className="working-tree-toolbar">
        <div>
          <strong>Session changes</strong>
          <span>{diff?.workspace.projectPath || session.cwd || 'Unknown project'}</span>
          {diff && (
            <span className="workspace-details" title={diff.workspace.worktreePath}>
              {diff.workspace.branch} · {archived ? 'Archived' : diff.workspace.worktreePath}
            </span>
          )}
        </div>
        <button
          className="secondary-button"
          type="button"
          onClick={() => void load()}
          disabled={loading || actionBusy}
          aria-label="Refresh changes"
        >
          ↻ Refresh
        </button>
      </div>
      {session.kind === 'history' && diff && (
        <div className="workspace-actions" aria-label="Workspace controls">
          {!archived && (
            <button
              className="secondary-button"
              type="button"
              onClick={() => void archive()}
              disabled={actionBusy || loading}
            >
              Archive workspace
            </button>
          )}
          <button
            className="secondary-button danger-button"
            type="button"
            onClick={() => void remove()}
            disabled={actionBusy || loading}
          >
            Delete workspace
          </button>
        </div>
      )}
      {error ? (
        <div className="diff-error" role="alert">
          <p>{error}</p>
          {errorCode === 'session_diff_unavailable' && (
            <p>
              Existing shared-checkout changes cannot be attributed reliably. Close and resume this
              session to begin tracking changes in a managed worktree.
            </p>
          )}
          <button className="secondary-button" type="button" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : loading && !diff ? (
        <p className="empty-state">Loading session changes…</p>
      ) : diff?.patch && stats ? (
        <>
          <div className="working-tree-summary">
            <span>
              {stats.files} {stats.files === 1 ? 'file' : 'files'} changed
            </span>
            <span className="diff-additions">+{stats.additions}</span>
            <span className="diff-deletions">−{stats.deletions}</span>
            {loading && <span>Refreshing…</span>}
          </div>
          {diff.truncated && (
            <p className="diff-truncated" role="status">
              This diff is too large to display completely. Refresh after reviewing the visible
              changes.
            </p>
          )}
          <DiffPatch diff={diff.patch} label="Session diff" />
        </>
      ) : (
        <p className="empty-state">
          This session has no changes relative to its original baseline. Committed, staged,
          unstaged, and untracked session work will appear here.
        </p>
      )}
    </section>
  );
}
