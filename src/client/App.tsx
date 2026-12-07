import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  BootstrapData,
  CreateSessionInput,
  ModelInfo,
  SessionDetail,
  SessionSummary,
} from '../shared/types';
import { OPEN_SESSION_EVENT } from '../shared/notifications';
import { api, isConnectionError, subscribe } from './api';
import { NewSessionDialog } from './NewSessionDialog';
import { SessionHome } from './SessionHome';
import { SessionView } from './SessionView';
import { useMediaQuery } from './useMediaQuery';
import { useSessionNotifications } from './useNotifications';
import { archiveWorkspaceWithConfirm } from './workspace-actions';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

function locationSessionId(): string | undefined {
  return new URL(window.location.href).searchParams.get('session') ?? undefined;
}

function updateLocationSession(sessionId?: string, replace = false): void {
  const url = new URL(window.location.href);
  if (sessionId) url.searchParams.set('session', sessionId);
  else url.searchParams.delete('session');
  window.history[replace ? 'replaceState' : 'pushState']({}, '', url);
}

function sessionHref(sessionId: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set('session', sessionId);
  return url.toString();
}

function findSession(data: BootstrapData, sessionId: string): SessionSummary | undefined {
  return [...data.liveSessions, ...data.historicalSessions].find(
    (session) => session.id === sessionId,
  );
}

/**
 * Finds the fresh copy of the selected session. A live pane ID is authoritative, but a
 * session keeps its identity through its JSONL path/session ID when it ended or was
 * resumed in another pane, so the view can follow it into History instead of freezing.
 */
function followSession(data: BootstrapData, current: SessionSummary): SessionSummary | undefined {
  const liveByPane =
    current.kind === 'live' && current.paneId
      ? data.liveSessions.find((session) => session.paneId === current.paneId)
      : undefined;
  if (liveByPane) return liveByPane;
  return [...data.liveSessions, ...data.historicalSessions].find(
    (session) =>
      (current.sessionId !== undefined && session.sessionId === current.sessionId) ||
      (current.path !== undefined && session.path === current.path),
  );
}

/** Backoff for re-reading state while a phone wakes up and Tailscale reconnects. */
const RESUME_RETRY_LIMIT = 10;
function resumeRetryDelay(attempt: number): number {
  return Math.min(1000 * 2 ** (attempt - 1), 15_000);
}

export default function App() {
  const desktop = useMediaQuery('(min-width: 1200px)');
  const [data, setData] = useState<BootstrapData | undefined>(undefined);
  const [selected, setSelected] = useState<SessionSummary | undefined>(undefined);
  const [detail, setDetail] = useState<SessionDetail | undefined>(undefined);
  const [initializing, setInitializing] = useState(true);
  const [busy, setBusy] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  // Set when the device cannot reach the backend at all, which for a tailnet-only service
  // almost always means Tailscale is disconnected rather than that Hurrdurr is broken.
  const [unreachable, setUnreachable] = useState(false);
  const selectedRef = useRef<SessionSummary | undefined>(undefined);
  const draftsRef = useRef(new Map<string, string>());
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Resume refreshes can arrive before the tailnet is back, so they retry; concurrent
  // triggers (stream open, visibility, online) must not stack up duplicate reads.
  const resumeRetryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const resumeRetryAttempt = useRef(0);
  const resumeRefreshRunning = useRef(false);
  const appliedServerTime = useRef<string | undefined>(undefined);
  const notifications = useSessionNotifications(selected?.id);

  // The event stream reconnects on its own, so a dropped stream only becomes a visible
  // "not connected" notice once it stays down; a brief reconnect must not flash a warning.
  const setStreamConnected = useCallback((connected: boolean) => {
    if (connected) {
      clearTimeout(reconnectTimer.current);
      reconnectTimer.current = undefined;
      setUnreachable(false);
      return;
    }
    if (reconnectTimer.current) return;
    reconnectTimer.current = setTimeout(() => setUnreachable(true), 5000);
  }, []);

  useEffect(
    () => () => {
      clearTimeout(reconnectTimer.current);
      clearTimeout(resumeRetryTimer.current);
    },
    [],
  );

  const reportError = useCallback((cause: unknown) => {
    // A connection failure already drives the dedicated "not connected" notice, so a
    // second generic toast would only add noise.
    if (isConnectionError(cause)) {
      setError(undefined);
      setUnreachable(true);
      return;
    }
    setError(errorMessage(cause));
  }, []);

  const openSession = useCallback(
    async (session: SessionSummary, navigate = true) => {
      if (navigate) updateLocationSession(session.id);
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
        setUnreachable(false);
      } catch (cause) {
        reportError(cause);
      }
    },
    [reportError],
  );

  const clearSelection = useCallback(() => {
    selectedRef.current = undefined;
    setSelected(undefined);
    setDetail(undefined);
  }, []);

  const reconcileSelection = useCallback(
    (next: BootstrapData) => {
      const current = selectedRef.current;
      if (!current) return;
      const updated = followSession(next, current);
      if (!updated) {
        // The pane ended and Pi has no persisted session for it. Keeping the frozen
        // summary would leave a dead session (and its stale status) on screen after a
        // resume, so return to the list instead of preserving the selection.
        clearSelection();
        updateLocationSession(undefined, true);
        return;
      }
      selectedRef.current = updated;
      setSelected(updated);
    },
    [clearSelection],
  );

  const applyBootstrap = useCallback(
    (next: BootstrapData) => {
      // Concurrent refreshes (SSE, resume, a mutation) can resolve out of order. Bootstrap
      // carries the server's clock, so a read that started before one already applied
      // must not overwrite it and clear a selection the newer read kept.
      const applied = appliedServerTime.current;
      if (applied && next.serverTime < applied) return false;
      appliedServerTime.current = next.serverTime;
      setData(next);
      setUnreachable(false);
      reconcileSelection(next);
      return true;
    },
    [reconcileSelection],
  );

  const refreshBootstrap = useCallback(async () => {
    const next = await api.bootstrap();
    applyBootstrap(next);
    return next;
  }, [applyBootstrap]);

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
    // Bootstrap first: it reconciles the selection, and fetching detail for the old copy
    // of a session that no longer exists would only produce a spurious error.
    await refreshBootstrap();
    const current = selectedRef.current;
    if (current) await refreshDetail(current);
  }, [refreshBootstrap, refreshDetail]);

  const refreshAfterResume = useCallback(async () => {
    if (resumeRefreshRunning.current) return;
    resumeRefreshRunning.current = true;
    clearTimeout(resumeRetryTimer.current);
    resumeRetryTimer.current = undefined;
    try {
      await refreshAll();
      resumeRetryAttempt.current = 0;
    } catch (cause) {
      reportError(cause);
      // A resumed phone often becomes visible before Tailscale has finished reconnecting.
      // A single failed fetch would leave the frozen list on screen until an unrelated
      // event, so keep retrying while the page is visible.
      if (!isConnectionError(cause) || document.visibilityState === 'hidden') return;
      const attempt = resumeRetryAttempt.current + 1;
      if (attempt > RESUME_RETRY_LIMIT) return;
      resumeRetryAttempt.current = attempt;
      resumeRetryTimer.current = setTimeout(() => {
        void refreshAfterResume();
      }, resumeRetryDelay(attempt));
    } finally {
      resumeRefreshRunning.current = false;
    }
  }, [refreshAll, reportError]);

  useEffect(() => {
    const initialize = async () => {
      try {
        const next = await refreshBootstrap();
        const sessionId = locationSessionId();
        if (!sessionId) return;
        const session = findSession(next, sessionId);
        if (session) await openSession(session, false);
        else updateLocationSession(undefined, true);
      } catch (cause) {
        reportError(cause);
      } finally {
        setInitializing(false);
      }
    };
    void initialize();
  }, [openSession, refreshBootstrap, reportError]);

  useEffect(() => {
    const followHistory = () => {
      const sessionId = locationSessionId();
      if (!sessionId) {
        clearSelection();
        return;
      }
      if (selectedRef.current?.id === sessionId) return;
      const session = data ? findSession(data, sessionId) : undefined;
      if (session) void openSession(session, false);
      else clearSelection();
    };
    window.addEventListener('popstate', followHistory);
    return () => window.removeEventListener('popstate', followHistory);
  }, [clearSelection, data, openSession]);

  // A notification click asks the app to show that session. The service worker posts a
  // message (it cannot touch the DOM), while the page-constructor fallback fires an
  // event, so both paths land here.
  useEffect(() => {
    const open = (sessionId: string) => {
      const session = data ? findSession(data, sessionId) : undefined;
      if (!session) {
        // The session may have ended since the notice appeared; a reload resolves the
        // deep link against fresh state instead of leaving a stale selection.
        window.location.assign(sessionHref(sessionId));
        return;
      }
      void openSession(session);
    };
    const onOpenEvent = (event: Event) => {
      const sessionId = (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId;
      if (sessionId) open(sessionId);
    };
    const onWorkerMessage = (event: MessageEvent) => {
      const payload = event.data as { type?: unknown; sessionId?: unknown } | undefined;
      if (payload?.type === OPEN_SESSION_EVENT && typeof payload.sessionId === 'string') {
        open(payload.sessionId);
      }
    };
    window.addEventListener(OPEN_SESSION_EVENT, onOpenEvent);
    const serviceWorker = 'serviceWorker' in navigator ? navigator.serviceWorker : undefined;
    serviceWorker?.addEventListener('message', onWorkerMessage);
    return () => {
      window.removeEventListener(OPEN_SESSION_EVENT, onOpenEvent);
      serviceWorker?.removeEventListener('message', onWorkerMessage);
    };
  }, [data, openSession]);

  useEffect(
    () =>
      subscribe(
        () => {
          void refreshAll().catch(reportError);
        },
        (path) => {
          const current = selectedRef.current;
          if (current?.path === path) {
            void refreshDetail(current).catch(reportError);
          }
          void refreshBootstrap().catch(() => undefined);
        },
        setStreamConnected,
        () => {
          void refreshAfterResume();
        },
      ),
    [
      refreshAfterResume,
      refreshAll,
      refreshBootstrap,
      refreshDetail,
      reportError,
      setStreamConnected,
    ],
  );

  // A suspended phone resumes the page without replaying what it missed: the event stream
  // was dropped (and re-baselines silently on reconnect), and transcript changes that
  // happened meanwhile are gone. Re-read state whenever the page becomes visible again,
  // otherwise a session that settled (or ended) while the app was backgrounded stays on
  // screen with the state it froze with. Retry while visible because the tailnet itself
  // may still be reconnecting, and cover bfcache restores plus network recovery.
  useEffect(() => {
    const revalidate = () => {
      resumeRetryAttempt.current = 0;
      void refreshAfterResume();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        revalidate();
      } else {
        clearTimeout(resumeRetryTimer.current);
        resumeRetryTimer.current = undefined;
      }
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) revalidate();
    };
    const onOnline = () => {
      if (document.visibilityState === 'visible') revalidate();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onOnline);
      clearTimeout(resumeRetryTimer.current);
    };
  }, [refreshAfterResume]);

  useEffect(() => {
    if (!newOpen) return;
    let cancelled = false;
    void api
      .models()
      .then((result) => {
        if (!cancelled) setModels(result.models);
      })
      // Model suggestions are a convenience; the field still accepts free text.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [newOpen]);

  const back = () => {
    updateLocationSession(undefined, true);
    clearSelection();
    void refreshBootstrap().catch(reportError);
  };

  const retryConnection = () => {
    resumeRetryAttempt.current = 0;
    void refreshAfterResume();
  };

  const updateDraft = useCallback((sessionId: string, draft: string) => {
    if (draft) draftsRef.current.set(sessionId, draft);
    else draftsRef.current.delete(sessionId);
  }, []);

  const create = async (input: CreateSessionInput) => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.create(input);
      setNewOpen(false);
      const dataNow = await api.bootstrap();
      applyBootstrap(dataNow);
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
      applyBootstrap(dataNow);
      const resumed = dataNow.liveSessions.find((session) => session.paneId === result.paneId);
      if (resumed) await openSession(resumed);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  // Archiving is offered inline in the History pane, so it refreshes bootstrap (to update the
  // card) and the open detail view (to show the workspace as archived) in one pass.
  const archive = async (session: SessionSummary) => {
    setBusy(true);
    setError(undefined);
    try {
      if ((await archiveWorkspaceWithConfirm(session)) === 'cancelled') return;
      await refreshAll();
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  const sessionView = selected ? (
    <SessionView
      key={selected.id}
      summary={selected}
      detail={detail}
      busy={busy}
      projects={data?.projects ?? []}
      desktop={desktop}
      initialDraft={draftsRef.current.get(selected.id) ?? ''}
      onDraftChange={(draft) => updateDraft(selected.id, draft)}
      onBack={back}
      onRefresh={refreshAll}
      onChanged={refreshAll}
      onClosed={back}
      onResume={resume}
      onError={reportError}
    />
  ) : undefined;

  return (
    <>
      {data && desktop ? (
        <div className="desktop-workspace">
          <SessionHome
            data={data}
            busy={busy}
            notifications={notifications}
            desktop
            selectedSessionId={selected?.id}
            onNew={() => setNewOpen(true)}
            onOpen={openSession}
            onResume={resume}
            onArchive={(session) => void archive(session)}
          />
          {sessionView ?? (
            <main className="desktop-empty-state">
              <div>
                <h1>Select a session</h1>
                <p>Choose a live or historical session to view its conversation.</p>
              </div>
            </main>
          )}
        </div>
      ) : sessionView ? (
        sessionView
      ) : data ? (
        <SessionHome
          data={data}
          busy={busy}
          notifications={notifications}
          onNew={() => setNewOpen(true)}
          onOpen={openSession}
          onResume={resume}
          onArchive={(session) => void archive(session)}
        />
      ) : (
        <main className="loading-screen">
          <img className="brand-mark" src="/icons/icon-192.png" alt="" />
          <h1>hurrdurr</h1>
          <p>
            {initializing
              ? 'Connecting to your private workspace…'
              : unreachable
                ? 'Hurrdurr can\u2019t reach its server, which usually means this device is not connected to Tailscale. Hurrdurr only works over your tailnet.'
                : 'Could not load sessions.'}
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
          models={models}
          busy={busy}
          onCancel={() => setNewOpen(false)}
          onCreate={create}
        />
      )}
      {busy && selected && <div className="busy-banner">Working with Hurrdurr…</div>}
      {unreachable && data && (
        <div className="connection-banner" role="alert">
          <span>
            Can&apos;t reach Hurrdurr, so live updates are paused. Check that this device is
            connected to Tailscale, then retry.
          </span>
          <button type="button" onClick={retryConnection}>
            Retry
          </button>
        </div>
      )}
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
