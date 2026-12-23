import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { SessionDiff, SessionSummary } from '../shared/types';
import { api, ApiError } from './api';
import { DiffPatch } from './DiffPatch';
import { splitPatchFiles, summarizePatchFiles } from './diff-files';
import { archiveWorkspaceWithConfirm, deleteSessionWithConfirm } from './workspace-actions';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Could not load session changes.';
}

const COPY_FEEDBACK_MS = 2000;

function WorkspacePathButton({
  path,
  copied,
  onCopy,
}: {
  path: string;
  copied: boolean;
  onCopy: (path: string) => Promise<void>;
}) {
  return (
    <button
      className={`workspace-path-button${copied ? ' is-copied' : ''}`}
      type="button"
      onClick={() => void onCopy(path)}
      aria-label={copied ? 'Copied workspace path' : `Copy workspace path: ${path}`}
    >
      <span className="workspace-path-text">{path}</span>
      {copied && (
        <span className="workspace-path-feedback" aria-hidden="true">
          Copied
        </span>
      )}
    </button>
  );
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
  const [copiedPath, setCopiedPath] = useState<string | undefined>(undefined);
  const [copyError, setCopyError] = useState<string | undefined>(undefined);
  const copyTimeout = useRef<number | undefined>(undefined);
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

  // Bootstrap polling hands back a freshly built summary object on every transcript event,
  // even when nothing about this session changed. Reloading on the summary's content instead
  // of its object identity keeps the toolbar from re-fetching (and briefly disabling its
  // actions) every few seconds while another session is writing. `modified`, `messageCount`,
  // and `preview` move on every append, so they are excluded: `refreshRevision` covers the
  // changes that actually alter the working tree, and reloading a git diff per write was
  // pure waste.
  const sessionSignature = JSON.stringify([
    session.id,
    session.kind,
    session.paneId,
    session.path,
    session.sessionId,
    session.name,
    session.workspace?.archived,
    session.repositoryName,
  ]);
  useEffect(() => {
    void load();
    return () => {
      requestId.current += 1;
    };
  }, [load, refreshRevision, sessionSignature]);

  useEffect(
    () => () => {
      window.clearTimeout(copyTimeout.current);
    },
    [],
  );

  const copyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
    } catch {
      setCopyError('Could not copy the workspace path. Select it and copy it manually.');
      return;
    }
    setCopyError(undefined);
    setCopiedPath(path);
    window.clearTimeout(copyTimeout.current);
    copyTimeout.current = window.setTimeout(() => setCopiedPath(undefined), COPY_FEEDBACK_MS);
  };

  const archive = async () => {
    setActionBusy(true);
    setError(undefined);
    setErrorCode(undefined);
    try {
      if ((await archiveWorkspaceWithConfirm(session)) === 'cancelled') return;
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
    setActionBusy(true);
    setError(undefined);
    setErrorCode(undefined);
    try {
      if ((await deleteSessionWithConfirm(session)) === 'cancelled') return;
      onDeleted();
    } catch (cause) {
      setError(errorMessage(cause));
      setErrorCode(cause instanceof ApiError ? cause.code : undefined);
    } finally {
      setActionBusy(false);
    }
  };

  const patch = diff?.patch;
  // Split once per patch so the toolbar totals and the per-file rows agree, and
  // key each row by its identity so an uncontrolled `<details>` keeps its open
  // state when a refresh returns the same files.
  const { files, fileKeys, stats } = useMemo(() => {
    const nextFiles = splitPatchFiles(patch ?? '');
    const seen = new Map<string, number>();
    const keys = nextFiles.map((file) => {
      const identity = `${file.previousPath ?? ''}\u0000${file.path}`;
      const occurrence = seen.get(identity) ?? 0;
      seen.set(identity, occurrence + 1);
      return `${identity}\u0000${occurrence}`;
    });
    return { files: nextFiles, fileKeys: keys, stats: summarizePatchFiles(nextFiles) };
  }, [patch]);
  const archived = diff?.workspace.archived;
  const workspacePath = diff?.workspace.worktreePath;
  return (
    <section className="working-tree-view" aria-label="Session changes">
      <div className="working-tree-toolbar">
        <div className="working-tree-heading">
          <strong>Session changes</strong>
          <span className="workspace-paths">
            {workspacePath && (
              <WorkspacePathButton
                path={workspacePath}
                copied={copiedPath === workspacePath}
                onCopy={copyPath}
              />
            )}
          </span>
          {diff?.patch && stats && (
            <div className="working-tree-summary">
              <span>
                {stats.files} {stats.files === 1 ? 'file' : 'files'} changed
              </span>
              <span className="diff-additions">+{stats.additions}</span>
              <span className="diff-deletions">−{stats.deletions}</span>
            </div>
          )}
        </div>
      </div>
      {copyError && (
        <p className="workspace-copy-error" role="alert">
          {copyError}
        </p>
      )}
      {session.kind === 'history' && diff && (
        <div className="workspace-actions" aria-label="Workspace controls">
          {!archived && (
            <button
              className="secondary-button"
              type="button"
              onClick={() => void archive()}
              disabled={actionBusy}
            >
              Archive workspace
            </button>
          )}
          <button
            className="secondary-button danger-button"
            type="button"
            onClick={() => void remove()}
            disabled={actionBusy}
          >
            Delete session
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
      ) : diff?.patch && files.length > 0 ? (
        <>
          {diff.truncated && (
            <p className="diff-truncated" role="status">
              This diff is too large to display completely. Refresh after reviewing the visible
              changes.
            </p>
          )}
          <div className="diff-files" role="group" aria-label="Session diff">
            {files.map((file, index) => {
              const label =
                file.previousPath && file.previousPath !== file.path
                  ? `${file.previousPath} → ${file.path}`
                  : file.path;
              return (
                <details className="diff-file" key={fileKeys[index]!}>
                  <summary className="diff-file-summary">
                    <span className="diff-file-path">{label}</span>
                    <span className="diff-file-stats">
                      {file.binary ? (
                        <span className="diff-file-hint">binary</span>
                      ) : (
                        <>
                          <span className="diff-additions">+{file.additions}</span>
                          <span className="diff-deletions">−{file.deletions}</span>
                        </>
                      )}
                    </span>
                  </summary>
                  <DiffPatch diff={file.patch} label={`Diff for ${file.path}`} />
                </details>
              );
            })}
          </div>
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
