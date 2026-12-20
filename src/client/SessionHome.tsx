import { useMemo, useState } from 'react';

import type { BootstrapData, ProjectInfo, SessionSummary } from '../shared/types';
import { NotificationToggle } from './NotificationToggle';
import { repositoryName } from './session-names';
import { StatusBadge } from './StatusBadge';
import type { NotificationControls } from './useNotifications';

function ArchiveIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" focusable="false">
      <path
        d="M2 3.25h12v2.5H2v-2.5Zm.75 3.5h10.5v6.5a.75.75 0 0 1-.75.75H3.5a.75.75 0 0 1-.75-.75V6.75Zm3.5 1.75h3.5v1.5H6.25v-1.5Z"
        fill="currentColor"
      />
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" width="18" height="18" focusable="false">
      <path
        d="M6.6 1.5h2.8l.35 1.82c.38.13.74.32 1.07.56l1.72-.68 1.4 2.42-1.36 1.26c.04.2.06.41.06.62s-.02.42-.06.62l1.36 1.26-1.4 2.42-1.72-.68c-.33.24-.69.43-1.07.56l-.35 1.82H6.6l-.35-1.82a5.1 5.1 0 0 1-1.07-.56l-1.72.68-1.4-2.42 1.36-1.26A3.7 3.7 0 0 1 3.36 7.5c0-.21.02-.42.06-.62L2.06 5.62l1.4-2.42 1.72.68c.33-.24.69-.43 1.07-.56L6.6 1.5Zm1.4 3.75a2.25 2.25 0 1 0 0 4.5 2.25 2.25 0 0 0 0-4.5Z"
        fill="currentColor"
      />
    </svg>
  );
}

function DeleteIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" focusable="false">
      <path
        d="M5.5 5.5A.5.5 0 0 1 6 6v6a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5m2.5 0a.5.5 0 0 1 .5.5v6a.5.5 0 0 1-1 0V6a.5.5 0 0 1 .5-.5m3 .5a.5.5 0 0 0-1 0v6a.5.5 0 0 0 1 0z"
        fill="currentColor"
      />
      <path
        d="M14.5 3a1 1 0 0 1-1 1H13v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V4h-.5a1 1 0 0 1-1-1V2a1 1 0 0 1 1-1H6a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1h3.5a1 1 0 0 1 1 1zM4.118 4 4 4.059V13a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1V4.059L11.882 4zM2.5 3h11V2h-11z"
        fill="currentColor"
      />
    </svg>
  );
}

function SessionCard({
  session,
  selected,
  projects,
  busy,
  onOpen,
  onResume,
  onArchive,
  onDelete,
}: {
  session: SessionSummary;
  selected: boolean;
  projects: ProjectInfo[];
  busy: boolean;
  onOpen: () => void;
  onResume?: () => void;
  onArchive?: () => void;
  onDelete?: () => void;
}) {
  const archived = session.workspace?.archived === true;
  const asyncWorking = session.kind === 'live' ? (session.asyncRuns?.active ?? 0) : 0;
  const asyncWorkingText = `${asyncWorking} subagent${asyncWorking === 1 ? '' : 's'} working`;
  const asyncWorkingLabel = `${asyncWorkingText} in the background`;
  return (
    <article className={`session-card${selected ? ' selected' : ''}`}>
      <button
        className="session-open"
        type="button"
        onClick={onOpen}
        aria-current={selected ? 'page' : undefined}
      >
        <span className="session-card-top">
          <strong>{session.name}</strong>
          {session.status && <StatusBadge status={session.status} />}
        </span>
        <span className="session-meta">
          <span>{repositoryName(session, projects)}</span>
          {asyncWorking > 0 && (
            <span
              className="session-async-chip"
              title={asyncWorkingLabel}
              aria-label={asyncWorkingLabel}
            >
              {asyncWorkingText}
            </span>
          )}
          {archived && <span className="session-archived-badge">Archived</span>}
          <span>{session.messageCount} messages</span>
        </span>
        {session.mapping && session.mapping !== 'mapped' && (
          <span className="mapping-warning">Structured history {session.mapping}</span>
        )}
      </button>
      {((onResume && session.path) || onArchive || onDelete) && (
        <div className="session-card-actions">
          {onResume && session.path && (
            <button
              className="session-icon-button session-resume-button"
              type="button"
              onClick={onResume}
              aria-label="Resume in Hurrdurr"
              title="Resume in Hurrdurr"
            >
              <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" focusable="false">
                <path d="M5 3.5v9l7-4.5-7-4.5Z" fill="currentColor" />
              </svg>
            </button>
          )}
          {onArchive && (
            <button
              className="session-icon-button session-archive-button"
              type="button"
              onClick={onArchive}
              disabled={busy}
              aria-label="Archive workspace"
              title="Archive workspace"
            >
              <ArchiveIcon />
            </button>
          )}
          {onDelete && (
            <button
              className="session-icon-button session-delete-button"
              type="button"
              onClick={onDelete}
              disabled={busy}
              aria-label="Delete session"
              title="Delete session"
            >
              <DeleteIcon />
            </button>
          )}
        </div>
      )}
    </article>
  );
}

export function SessionHome({
  data,
  busy,
  notifications,
  desktop = false,
  selectedSessionId,
  onNew,
  onSettings,
  onOpen,
  onResume,
  onArchive,
  onDelete,
  onCleanup,
}: {
  data: BootstrapData;
  busy: boolean;
  notifications: NotificationControls;
  desktop?: boolean;
  selectedSessionId?: string;
  onNew: () => void;
  onSettings: () => void;
  onOpen: (session: SessionSummary) => void;
  onResume: (path: string) => void;
  onArchive?: (session: SessionSummary) => void;
  onDelete?: (session: SessionSummary) => void;
  onCleanup?: () => void;
}) {
  const [tab, setTab] = useState<'live' | 'history'>('live');
  const Shell = desktop ? 'aside' : 'main';
  const [query, setQuery] = useState('');
  const sessions = tab === 'live' ? data.liveSessions : data.historicalSessions;
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return sessions;
    return sessions.filter((session) =>
      [session.name, session.cwd, session.preview].some((value) =>
        value.toLowerCase().includes(needle),
      ),
    );
  }, [query, sessions]);

  return (
    <Shell
      className={`home-shell${desktop ? ' session-sidebar' : ''}`}
      aria-label={desktop ? 'Sessions' : undefined}
    >
      <header className="home-header">
        <div className="brand-lockup">
          <img className="brand-avatar" src="/icons/icon-192.png" alt="" />
          <h1>hurrdurr</h1>
        </div>
        <div className="home-actions">
          <button
            className="settings-toggle"
            type="button"
            onClick={onSettings}
            aria-label="Settings"
            title="Settings"
          >
            <SettingsIcon />
          </button>
          <NotificationToggle controls={notifications} />
        </div>
      </header>
      <div className="home-controls">
        <div className="segmented" aria-label="Session type">
          <button
            type="button"
            className={tab === 'live' ? 'active' : ''}
            onClick={() => setTab('live')}
          >
            Live <span>{data.liveSessions.length}</span>
          </button>
          <button
            type="button"
            className={tab === 'history' ? 'active' : ''}
            onClick={() => setTab('history')}
          >
            History <span>{data.historicalSessions.length}</span>
          </button>
        </div>
        <input
          className="search-input"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search sessions"
          aria-label="Search sessions"
        />
        <div className="home-action-row">
          <button
            className="primary-button new-session-button"
            type="button"
            onClick={onNew}
            disabled={busy}
          >
            New Session
          </button>
          {tab === 'history' && onCleanup && (
            <button
              className="secondary-button cleanup-sessions-button"
              type="button"
              onClick={onCleanup}
              disabled={busy || data.historicalSessions.length === 0}
              aria-label="Clean up old sessions"
              title="Clean up old sessions"
            >
              Clean up
            </button>
          )}
        </div>
      </div>
      <section className="session-list" aria-live="polite">
        {filtered.map((session) => (
          <SessionCard
            key={session.id}
            session={session}
            selected={session.id === selectedSessionId}
            projects={data.projects}
            busy={busy}
            onOpen={() => onOpen(session)}
            onResume={tab === 'history' && session.path ? () => onResume(session.path!) : undefined}
            onArchive={
              tab === 'history' && onArchive && session.workspace && !session.workspace.archived
                ? () => onArchive(session)
                : undefined
            }
            onDelete={tab === 'history' && onDelete ? () => onDelete(session) : undefined}
          />
        ))}
        {!filtered.length && (
          <p className="empty-state">
            {query
              ? 'No matching sessions.'
              : tab === 'live'
                ? 'No live Pi sessions.'
                : 'No Pi history.'}
          </p>
        )}
      </section>
    </Shell>
  );
}
