import { useMemo, useState } from 'react';

import type { BootstrapData, SessionSummary } from '../shared/types';
import { StatusBadge } from './StatusBadge';

function shortCwd(cwd: string, projectsRoot: string): string {
  const root = projectsRoot.replace(/\/+$/, '');
  if (cwd === root) return root.split('/').at(-1) ?? root;
  if (!cwd.startsWith(`${root}/`)) return cwd;
  const rootName = root.split('/').at(-1) ?? 'projects';
  return `${rootName}/${cwd.slice(root.length + 1)}`;
}

function SessionCard({
  session,
  selected,
  onOpen,
  onResume,
  projectsRoot,
}: {
  session: SessionSummary;
  selected: boolean;
  onOpen: () => void;
  onResume?: () => void;
  projectsRoot: string;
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
        <span className="session-preview">{session.preview || 'No messages'}</span>
        <span className="session-meta">
          <span>{shortCwd(session.cwd, projectsRoot) || 'Unknown directory'}</span>
          <span>{session.messageCount} messages</span>
        </span>
        {session.mapping && session.mapping !== 'mapped' && (
          <span className="mapping-warning">Structured history {session.mapping}</span>
        )}
      </button>
      {onResume && session.path && (
        <button className="secondary-button resume-button" type="button" onClick={onResume}>
          Resume in Hurrdurr
        </button>
      )}
    </article>
  );
}

export function SessionHome({
  data,
  busy,
  desktop = false,
  selectedSessionId,
  onNew,
  onOpen,
  onResume,
}: {
  data: BootstrapData;
  busy: boolean;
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
          <img className="brand-avatar" src="/icons/derp-ram.webp" alt="" />
          <div>
            <span className="eyebrow">PRIVATE TAILNET</span>
            <h1>hurrdurr</h1>
          </div>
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
            selected={session.id === selectedSessionId}
            onOpen={() => onOpen(session)}
            onResume={tab === 'history' && session.path ? () => onResume(session.path!) : undefined}
            projectsRoot={data.projectsRoot}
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
