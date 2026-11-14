import { useCallback, useEffect, useRef, useState } from 'react';

import type { SessionSummary, WorkingTreeDiff } from '../shared/types';
import { api } from './api';
import { DiffPatch } from './DiffPatch';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Could not load working tree changes.';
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

export function WorkingTreeDiffView({
  session,
  refreshRevision,
}: {
  session: SessionSummary;
  refreshRevision: string;
}) {
  const [diff, setDiff] = useState<WorkingTreeDiff | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const requestId = useRef(0);
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError(undefined);
    try {
      const next = await api.workingTreeDiff(sessionRef.current);
      if (requestId.current === id) setDiff(next);
    } catch (cause) {
      if (requestId.current === id) setError(errorMessage(cause));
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

  const stats = diff ? summarize(diff.patch) : undefined;
  const latestCommit = diff?.source === 'latest-commit';
  const title = latestCommit ? 'Latest commit' : 'Working tree';
  return (
    <section className="working-tree-view" aria-label={`${title} changes`}>
      <div className="working-tree-toolbar">
        <div>
          <strong>{title}</strong>
          <span>{session.cwd || 'Unknown directory'}</span>
        </div>
        <button
          className="secondary-button"
          type="button"
          onClick={() => void load()}
          disabled={loading}
          aria-label="Refresh changes"
        >
          ↻ Refresh
        </button>
      </div>
      {error ? (
        <div className="diff-error" role="alert">
          <p>{error}</p>
          <button className="secondary-button" type="button" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : loading && !diff ? (
        <p className="empty-state">Loading working tree changes…</p>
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
          <DiffPatch diff={diff.patch} label={`${title} diff`} />
        </>
      ) : (
        <p className="empty-state">
          No uncommitted changes or commits to show. Staged, unstaged, and untracked files will
          appear here.
        </p>
      )}
    </section>
  );
}
