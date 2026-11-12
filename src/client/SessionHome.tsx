import { useMemo, useState } from 'react';

import type { BootstrapData, SessionSummary } from '../shared/types';

function shortCwd(cwd: string, projectsRoot = '/home/djehuty/projects/'): string {
  return cwd.startsWith(projectsRoot) ? `~/projects/${cwd.slice(projectsRoot.length)}` : cwd;
}

function SessionCard({
  session,
  onOpen,
  onResume,
}: {
  session: SessionSummary;
  onOpen: () => void;
  onResume?: () => void;
}) {
  return (
    <article className="session-card">
      <button className="session-open" type="button" onClick={onOpen}>
        <span className="session-card-top">
          <strong>{session.name}</strong>
          {session.status && (
            <span className={`status-pill ${session.status}`}>{session.status}</span>
          )}
        </span>
        <span className="session-preview">{session.preview || 'No messages'}</span>
        <span className="session-meta">
          <span>{shortCwd(session.cwd) || 'Unknown directory'}</span>
          <span>{session.messageCount} messages</span>
        </span>
        {session.mapping && session.mapping !== 'mapped' && (
          <span className="mapping-warning">Structured history {session.mapping}</span>
        )}
      </button>
      {onResume && session.path && (
        <button className="secondary-button resume-button" type="button" onClick={onResume}>
          Resume in Herdr
        </button>
      )}
    </article>
  );
}

export function SessionHome({
  data,
  busy,
  onNew,
  onOpen,
  onResume,
}: {
  data: BootstrapData;
  busy: boolean;
  onNew: () => void;
  onOpen: (session: SessionSummary) => void;
  onResume: (path: string) => void;
}) {
  const [tab, setTab] = useState<'live' | 'history'>('live');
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
    <main className="home-shell">
      <header className="home-header">
        <div>
          <span className="eyebrow">PRIVATE TAILNET</span>
          <h1>Herdr</h1>
        </div>
        <button className="primary-button" type="button" onClick={onNew} disabled={busy}>
          + New
        </button>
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
      </div>
      <section className="session-list" aria-live="polite">
        {filtered.map((session) => (
          <SessionCard
            key={session.id}
            session={session}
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
    </main>
  );
}
