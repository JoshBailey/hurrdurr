import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  BootstrapData,
  CreateSessionInput,
  SessionDetail,
  SessionSummary,
} from '../shared/types';
import { api, subscribe } from './api';
import { NewSessionDialog } from './NewSessionDialog';
import { SessionHome } from './SessionHome';
import { SessionView } from './SessionView';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

export default function App() {
  const [data, setData] = useState<BootstrapData | undefined>(undefined);
  const [selected, setSelected] = useState<SessionSummary | undefined>(undefined);
  const [detail, setDetail] = useState<SessionDetail | undefined>(undefined);
  const [initializing, setInitializing] = useState(true);
  const [busy, setBusy] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const selectedRef = useRef<SessionSummary | undefined>(undefined);

  const openSession = useCallback(async (session: SessionSummary) => {
    selectedRef.current = session;
    setSelected(session);
    setDetail(undefined);
    setError(undefined);
    try {
      const next =
        session.kind === 'live'
          ? await api.liveDetail(session)
          : await api.historyDetail(session.path!);
      if (selectedRef.current?.id === session.id) setDetail(next);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }, []);

  const refreshBootstrap = useCallback(async () => {
    const next = await api.bootstrap();
    setData(next);
    setSelected((current) => {
      if (!current) return undefined;
      const candidates = current.kind === 'live' ? next.liveSessions : next.historicalSessions;
      const updated = candidates.find((session) =>
        current.kind === 'live' ? session.paneId === current.paneId : session.path === current.path,
      );
      if (updated) selectedRef.current = updated;
      return updated ?? current;
    });
  }, []);

  const refreshDetail = useCallback(async (session: SessionSummary) => {
    const next =
      session.kind === 'live'
        ? await api.liveDetail(session)
        : await api.historyDetail(session.path!);
    if (selectedRef.current?.id === session.id || selectedRef.current?.paneId === session.paneId) {
      setDetail(next);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    const current = selectedRef.current;
    await Promise.all([refreshBootstrap(), current ? refreshDetail(current) : Promise.resolve()]);
  }, [refreshBootstrap, refreshDetail]);

  useEffect(() => {
    void refreshBootstrap()
      .catch((cause) => setError(errorMessage(cause)))
      .finally(() => setInitializing(false));
  }, [refreshBootstrap]);

  useEffect(
    () =>
      subscribe(
        () => {
          void refreshAll().catch((cause) => setError(errorMessage(cause)));
        },
        (path) => {
          const current = selectedRef.current;
          if (current?.path === path) {
            void refreshDetail(current).catch((cause) => setError(errorMessage(cause)));
          }
          void refreshBootstrap().catch(() => undefined);
        },
      ),
    [refreshAll, refreshBootstrap, refreshDetail],
  );

  const back = () => {
    selectedRef.current = undefined;
    setSelected(undefined);
    setDetail(undefined);
    void refreshBootstrap().catch((cause) => setError(errorMessage(cause)));
  };

  const create = async (input: CreateSessionInput) => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.create(input);
      setNewOpen(false);
      const dataNow = await api.bootstrap();
      setData(dataNow);
      const created = dataNow.liveSessions.find((session) => session.paneId === result.paneId);
      if (created) await openSession(created);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const resume = async (path: string) => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.resume(path);
      const dataNow = await api.bootstrap();
      setData(dataNow);
      const resumed = dataNow.liveSessions.find((session) => session.paneId === result.paneId);
      if (resumed) await openSession(resumed);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {selected ? (
        <SessionView
          key={selected.path ?? selected.paneId}
          summary={selected}
          detail={detail}
          busy={busy}
          onBack={back}
          onRefresh={refreshAll}
          onChanged={refreshAll}
          onClosed={back}
          onResume={resume}
          onError={(cause) => setError(errorMessage(cause))}
        />
      ) : data ? (
        <SessionHome
          data={data}
          busy={busy}
          onNew={() => setNewOpen(true)}
          onOpen={openSession}
          onResume={resume}
        />
      ) : (
        <main className="loading-screen">
          <div className="brand-mark">H</div>
          <h1>Herdr</h1>
          <p>
            {initializing ? 'Connecting to your private workspace…' : 'Could not load sessions.'}
          </p>
          {!initializing && (
            <button
              className="primary-button"
              type="button"
              onClick={() => window.location.reload()}
            >
              Retry
            </button>
          )}
        </main>
      )}
      {newOpen && data && (
        <NewSessionDialog
          projects={data.projects}
          busy={busy}
          onCancel={() => setNewOpen(false)}
          onCreate={create}
        />
      )}
      {busy && selected && <div className="busy-banner">Working with Herdr…</div>}
      {error && (
        <div className="error-toast" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError(undefined)} aria-label="Dismiss error">
            ×
          </button>
        </div>
      )}
    </>
  );
}
