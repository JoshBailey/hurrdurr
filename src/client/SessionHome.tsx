import { useMemo, useState } from 'react';

import type { BootstrapData, ProjectInfo, SessionSummary } from '../shared/types';
import { NotificationToggle } from './NotificationToggle';
import { StatusBadge } from './StatusBadge';
import type { NotificationControls } from './useNotifications';

function repositoryName(session: SessionSummary, projects: ProjectInfo[]): string {
  if (session.repositoryName) return session.repositoryName;
  const cwd = session.cwd.replace(/\/+$/, '');
  const project = projects.find((candidate) => {
    const path = candidate.path.replace(/\/+$/, '');
    return cwd === path || cwd.startsWith(`${path}/`);
  });
  if (project) return project.name;
  return cwd.split('/').at(-1) || 'Unknown repository';
}

function SessionCard({
  session,
  selected,
  projects,
  onOpen,
  onResume,
}: {
  session: SessionSummary;
  selected: boolean;
  projects: ProjectInfo[];
  onOpen: () => void;
  onResume?: () => void;
}) {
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
          <span>{session.messageCount} messages</span>
        </span>
        {session.mapping && session.mapping !== 'mapped' && (
          <span className="mapping-warning">Structured history {session.mapping}</span>
        )}
      </button>
      {onResume && session.path && (
        <div className="session-card-actions">
          <button
            className="session-resume-button"
            type="button"
            onClick={onResume}
            aria-label="Resume in Hurrdurr"
            title="Resume in Hurrdurr"
          >
            <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16" focusable="false">
              <path d="M5 3.5v9l7-4.5-7-4.5Z" fill="currentColor" />
            </svg>
          </button>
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
  onOpen,
  onResume,
}: {
  data: BootstrapData;
  busy: boolean;
  notifications: NotificationControls;
  desktop?: boolean;
  selectedSessionId?: string;
  onNew: () => void;
  onOpen: (session: SessionSummary) => void;
  onResume: (path: string) => void;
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
        <NotificationToggle controls={notifications} />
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
        <button
          className="primary-button new-session-button"
          type="button"
          onClick={onNew}
          disabled={busy}
        >
          New Session
        </button>
      </div>
      <section className="session-list" aria-live="polite">
        {filtered.map((session) => (
          <SessionCard
            key={session.id}
            session={session}
            selected={session.id === selectedSessionId}
            projects={data.projects}
            onOpen={() => onOpen(session)}
            onResume={tab === 'history' && session.path ? () => onResume(session.path!) : undefined}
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
