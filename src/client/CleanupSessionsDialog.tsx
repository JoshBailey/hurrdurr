import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

import {
  MAX_SESSION_CLEANUP,
  type ProjectInfo,
  type SessionCleanupResult,
  type SessionSummary,
} from '../shared/types';
import { repositoryName } from './session-names';

const OLD_SESSION_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const UNMERGED_SESSION_CHANGES = 'unmerged_session_changes';

interface CleanupSessionRow {
  session: SessionSummary;
  path: string;
  modified: number | undefined;
}

function parseModified(modified: string | undefined): number | undefined {
  if (!modified) return undefined;
  const value = Date.parse(modified);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Historical sessions with a Pi JSONL path, oldest modification first so the default
 * selection and row order match what a user is most likely to want to clean up. Rows with
 * missing or invalid timestamps stay unselected and sort after dated rows.
 */
function cleanupRows(sessions: SessionSummary[]): CleanupSessionRow[] {
  return sessions
    .filter(
      (session): session is SessionSummary & { path: string } =>
        session.kind === 'history' && Boolean(session.path),
    )
    .map((session) => ({
      session,
      path: session.path,
      modified: parseModified(session.modified),
    }))
    .sort((left, right) => {
      if (left.modified === undefined && right.modified === undefined) return 0;
      if (left.modified === undefined) return 1;
      if (right.modified === undefined) return -1;
      return left.modified - right.modified;
    });
}

function isOlderThan30Days(row: CleanupSessionRow, now: number): boolean {
  return row.modified !== undefined && now - row.modified > OLD_SESSION_AGE_MS;
}

function formatModifiedDate(modified: number | undefined): string {
  if (modified === undefined) return 'Unknown date';
  return new Date(modified).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function mergeOutcome(
  previous: SessionCleanupResult,
  retry: SessionCleanupResult,
  retriedPaths: Set<string>,
): SessionCleanupResult {
  return {
    deleted: [...new Set([...previous.deleted, ...retry.deleted])],
    skipped: [...previous.skipped.filter((skip) => !retriedPaths.has(skip.path)), ...retry.skipped],
  };
}

export function CleanupSessionsDialog({
  sessions,
  projects,
  busy,
  onCancel,
  onCleanup,
}: {
  sessions: SessionSummary[];
  projects: ProjectInfo[];
  busy: boolean;
  onCancel: () => void;
  onCleanup: (paths: string[], discard?: boolean) => Promise<SessionCleanupResult>;
}) {
  const rows = useMemo(() => cleanupRows(sessions), [sessions]);
  const oldPaths = useMemo(
    () => rows.filter((row) => isOlderThan30Days(row, Date.now())).map((row) => row.path),
    [rows],
  );
  const [selected, setSelected] = useState<Set<string>>(() => new Set(oldPaths));
  const [outcome, setOutcome] = useState<SessionCleanupResult | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const dialogRef = useRef<HTMLElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );

  const disabled = busy || submitting;
  const selectedPaths = useMemo(
    () => rows.filter((row) => selected.has(row.path)).map((row) => row.path),
    [rows, selected],
  );
  const selectedCount = selectedPaths.length;
  const overLimit = selectedCount > MAX_SESSION_CLEANUP;
  const unmergedPaths = useMemo(
    () =>
      outcome
        ? [
            ...new Set(
              outcome.skipped
                .filter((skip) => skip.code === UNMERGED_SESSION_CHANGES)
                .map((skip) => skip.path),
            ),
          ]
        : [],
    [outcome],
  );
  const sessionNames = useMemo(() => {
    const names = new Map<string, string>();
    for (const session of sessions) {
      if (session.path) names.set(session.path, session.name);
    }
    return names;
  }, [sessions]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !disabled) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [disabled, onCancel]);

  useEffect(() => {
    cancelButtonRef.current?.focus();
    return () => returnFocusRef.current?.focus();
  }, []);

  const trapFocus = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Tab') return;
    const controls = dialogRef.current?.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled)',
    );
    if (!controls?.length) {
      event.preventDefault();
      return;
    }
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  const toggle = (path: string) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const runCleanup = async (paths: string[], discard: boolean) => {
    if (disabled || paths.length === 0 || paths.length > MAX_SESSION_CLEANUP) return;
    setSubmitting(true);
    setError(undefined);
    try {
      const result = await onCleanup(paths, discard);
      setOutcome((previous) =>
        previous && discard ? mergeOutcome(previous, result, new Set(paths)) : result,
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Session cleanup failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const confirmCleanup = () => {
    if (disabled || selectedCount === 0 || overLimit) return;
    void runCleanup(selectedPaths, false);
  };

  const retryUnmerged = () => {
    if (disabled || unmergedPaths.length === 0) return;
    void runCleanup(unmergedPaths, true);
  };

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={disabled ? undefined : onCancel}
    >
      <section
        ref={dialogRef}
        className="dialog cleanup-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cleanup-sessions-title"
        aria-describedby="cleanup-sessions-description"
        onKeyDown={trapFocus}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="dialog-handle" />
        <h2 id="cleanup-sessions-title">Clean up old sessions</h2>
        <p className="dialog-description" id="cleanup-sessions-description">
          Permanently delete selected Pi conversations and their managed Git workspaces. This cannot
          be undone.
        </p>
        {error && (
          <p className="cleanup-error" role="alert">
            {error}
          </p>
        )}
        {outcome ? (
          <div className="cleanup-outcome">
            <p className="cleanup-outcome-summary">
              Deleted {outcome.deleted.length}{' '}
              {outcome.deleted.length === 1 ? 'session' : 'sessions'}.
            </p>
            {outcome.skipped.length > 0 ? (
              <>
                <p className="dialog-description">These sessions were kept:</p>
                <ul className="cleanup-skipped-list" aria-label="Skipped sessions">
                  {outcome.skipped.map((skip) => (
                    <li key={skip.path} className="cleanup-skipped-row">
                      <span className="cleanup-skipped-name">
                        {sessionNames.get(skip.path) ?? skip.path}
                      </span>
                      <span className="cleanup-skipped-code">{skip.code}</span>
                      <span className="cleanup-skipped-message">{skip.message}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="dialog-description">All selected sessions were deleted.</p>
            )}
          </div>
        ) : (
          <>
            <div className="cleanup-controls">
              <button
                className="secondary-button"
                type="button"
                onClick={() => setSelected(new Set(oldPaths))}
                disabled={disabled}
              >
                Select older than 30 days
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={() => setSelected(new Set(rows.map((row) => row.path)))}
                disabled={disabled}
              >
                Select all
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={() => setSelected(new Set())}
                disabled={disabled}
              >
                Clear
              </button>
            </div>
            <p className="dialog-description cleanup-selection-summary">
              {selectedCount} of {rows.length} sessions selected.
            </p>
            {overLimit && (
              <p className="cleanup-limit-message" role="status">
                Select at most {MAX_SESSION_CLEANUP} sessions at a time ({selectedCount} selected).
              </p>
            )}
            <ul className="cleanup-session-list" aria-label="Historical sessions">
              {rows.map((row) => {
                const archived = row.session.workspace?.archived === true;
                return (
                  <li key={row.path} className="cleanup-session-row">
                    <label className="cleanup-session-option">
                      <input
                        className="cleanup-session-checkbox"
                        type="checkbox"
                        checked={selected.has(row.path)}
                        onChange={() => toggle(row.path)}
                        disabled={disabled}
                        aria-label={`Select ${row.session.name}`}
                      />
                      <span className="cleanup-session-details">
                        <strong>{row.session.name}</strong>
                        <span className="cleanup-session-meta">
                          <span>{repositoryName(row.session, projects)}</span>
                          <span>{row.session.messageCount} messages</span>
                          <time
                            dateTime={row.modified === undefined ? undefined : row.session.modified}
                          >
                            {formatModifiedDate(row.modified)}
                          </time>
                          {archived && <span className="session-archived-badge">Archived</span>}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
              {rows.length === 0 && (
                <li className="cleanup-empty">No historical sessions available to clean up.</li>
              )}
            </ul>
          </>
        )}
        <div className="dialog-actions">
          <button
            ref={cancelButtonRef}
            className="secondary-button"
            type="button"
            onClick={onCancel}
            disabled={disabled}
          >
            Cancel
          </button>
          {outcome ? (
            unmergedPaths.length > 0 ? (
              <button
                className="danger-confirm-button"
                type="button"
                onClick={retryUnmerged}
                disabled={disabled}
              >
                {submitting ? 'Deleting…' : 'Delete and discard unmerged commits'}
              </button>
            ) : null
          ) : (
            <button
              className="danger-confirm-button"
              type="button"
              onClick={confirmCleanup}
              disabled={disabled || selectedCount === 0 || overLimit}
            >
              {submitting
                ? 'Deleting…'
                : `Delete ${selectedCount} ${selectedCount === 1 ? 'session' : 'sessions'}`}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
