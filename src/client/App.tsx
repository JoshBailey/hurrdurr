import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  BootstrapData,
  CreateRepositoryInput,
  CreateSessionInput,
  ModelInfo,
  PiDefaults,
  PiSettingsInfo,
  ProjectInfo,
  SessionCleanupResult,
  SessionDetail,
  SessionSummary,
  UpdatePiSettingsInput,
} from '../shared/types';
import { OPEN_SESSION_EVENT } from '../shared/notifications';
import { api, isAbortError, isConnectionError, subscribe } from './api';
import { CleanupSessionsDialog } from './CleanupSessionsDialog';
import { NewSessionDialog } from './NewSessionDialog';
import { RefreshScheduler } from './refresh-scheduler';
import { SessionHome } from './SessionHome';
import { SettingsDialog } from './SettingsDialog';
import { SessionView } from './SessionView';
import { withStableItems } from './transcript-items';
import { useMediaQuery } from './useMediaQuery';
import { useSessionNotifications } from './useNotifications';
import { archiveWorkspaceWithConfirm, deleteSessionWithConfirm } from './workspace-actions';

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

/**
 * A working Pi session appends to its JSONL continuously, so the watcher reports changes
 * many times per second. Wait for a write burst to settle, then refresh at most once per
 * interval; refetching the transcript per event was the largest source of load.
 */
const TRANSCRIPT_SETTLE_MS = 250;
const DETAIL_REFRESH_INTERVAL_MS = 1000;
/** Session-list refreshes only move names, counts, and statuses, so they can lag further. */
const BOOTSTRAP_REFRESH_INTERVAL_MS = 3000;
/**
 * A suspended phone resumes with the DOM it froze: the session list, statuses, and open
 * transcript are exactly as old as the last read that landed, and Android may keep that
 * page for days. State older than this is never presented as current — a reveal re-reads
 * it and holds the stale screen behind a loader until the read confirms what still exists.
 */
const TRUSTED_STATE_AGE_MS = 30_000;
/**
 * Safety net for a resume that reports no `visibilitychange` (some Android builds restore
 * the activity without one) and for a page left running for a long time: re-read state
 * whenever the copy on screen has gone unconfirmed, so nothing frozen can stay forever.
 */
const FRESHNESS_WATCHDOG_MS = 60_000;

const UNREACHABLE_MESSAGE =
  'Hurrdurr can\u2019t reach its server, which usually means this device is not connected to Tailscale. Hurrdurr only works over your tailnet.';

/**
 * Fields of a session summary that change what the transcript view renders around the
 * messages. `modified` and `messageCount` change on every append, so comparing them would
 * refetch the transcript on every session-list refresh.
 */
function detailSignature(session: SessionSummary): string {
  return JSON.stringify([
    session.id,
    session.kind,
    session.paneId,
    session.path,
    session.sessionId,
    session.name,
    session.status,
    session.cwd,
    session.asyncRuns?.active,
  ]);
}

export default function App() {
  const desktop = useMediaQuery('(min-width: 1200px)');
  const [data, setData] = useState<BootstrapData | undefined>(undefined);
  // Deep links, notification clicks, and Back all resolve a session ID against the latest
  // list. Reading it through a ref keeps those handlers correct even when the event arrives
  // before the bootstrap that populated state has finished its render.
  const dataRef = useRef<BootstrapData | undefined>(undefined);
  const [selected, setSelected] = useState<SessionSummary | undefined>(undefined);
  const [detail, setDetail] = useState<SessionDetail | undefined>(undefined);
  const [initializing, setInitializing] = useState(true);
  const [busy, setBusy] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsDefaults, setSettingsDefaults] = useState<PiDefaults | undefined>(undefined);
  const [settingsInfo, setSettingsInfo] = useState<PiSettingsInfo | undefined>(undefined);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);
  // Set when the device cannot reach the backend at all, which for a tailnet-only service
  // almost always means Tailscale is disconnected rather than that Hurrdurr is broken.
  const [unreachable, setUnreachable] = useState(false);
  const selectedRef = useRef<SessionSummary | undefined>(undefined);
  // Tracks which summary the loaded transcript belongs to, so a session-list refresh can
  // tell "nothing the view cares about changed" from "this session started or settled"
  // without refetching the transcript every time Pi writes.
  const detailSignatureRef = useRef<string | undefined>(undefined);
  const detailRequest = useRef<AbortController | undefined>(undefined);
  const bootstrapRequest = useRef<Promise<BootstrapData> | undefined>(undefined);
  const draftsRef = useRef(new Map<string, string>());
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Resume refreshes can arrive before the tailnet is back, so they retry; concurrent
  // triggers (stream open, visibility, online) must not stack up duplicate reads.
  const resumeRetryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const resumeRetryAttempt = useRef(0);
  const resumeRefreshRunning = useRef(false);
  const appliedServerTime = useRef<string | undefined>(undefined);
  // When the copy on screen was last confirmed by a read from the server. Everything the
  // page renders is at most this old, which is what the freshness gate below trusts.
  const confirmedAt = useRef<number | undefined>(undefined);
  // Set while a reveal is waiting for that confirmation. A list frozen before a sleep is
  // not shown again until the server says which sessions still exist.
  const [confirming, setConfirming] = useState(false);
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
      // A transcript for the session being left is no longer wanted.
      detailRequest.current?.abort();
      selectedRef.current = session;
      // Claim the summary before the read starts: a session-list refresh that lands while
      // this transcript is still loading must not treat it as missing and start a second,
      // competing read of the same (possibly very large) file.
      detailSignatureRef.current = detailSignature(session);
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
        // Release the claim so the next session-list refresh retries the transcript.
        if (selectedRef.current?.id === session.id) detailSignatureRef.current = undefined;
        reportError(cause);
      }
    },
    [reportError],
  );

  const clearSelection = useCallback(() => {
    detailRequest.current?.abort();
    detailSignatureRef.current = undefined;
    selectedRef.current = undefined;
    setSelected(undefined);
    setDetail(undefined);
  }, []);

  const refreshDetail = useCallback(async (session: SessionSummary) => {
    // A newer request supersedes an older one: without this a slow transcript response
    // could land after a fresh one and repaint content the user already moved past.
    detailRequest.current?.abort();
    const controller = new AbortController();
    detailRequest.current = controller;
    // Claim the summary while its read is in flight so a concurrent session-list refresh
    // does not supersede it with a second read of the same transcript.
    detailSignatureRef.current = detailSignature(session);
    try {
      const next =
        session.kind === 'live'
          ? await api.liveDetail(session, controller.signal)
          : await api.historyDetail(session.path!, controller.signal);
      if (detailRequest.current !== controller) return;
      if (
        selectedRef.current?.id === session.id ||
        selectedRef.current?.paneId === session.paneId
      ) {
        // Reuse unchanged items so memoized cards do not re-render (and re-parse Markdown)
        // on every refresh.
        setDetail((previous) => withStableItems(previous, next));
      }
    } catch (cause) {
      if (isAbortError(cause)) return;
      if (detailRequest.current === controller) detailSignatureRef.current = undefined;
      throw cause;
    } finally {
      if (detailRequest.current === controller) detailRequest.current = undefined;
    }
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
      // Transcript content arrives through its own debounced event. Refetch it here when
      // the session's identity, status, or name changed — the parts the view renders
      // around the messages, including whether the composer accepts a prompt — and on
      // every refresh while detached subagent work is active: its step-level progress
      // lives in run-state artifacts, not the transcript, so a changed list revision
      // tells the client to read the detail again.
      if (
        detailSignatureRef.current !== detailSignature(updated) ||
        (updated.asyncRuns?.active ?? 0) > 0
      ) {
        void refreshDetail(updated).catch(reportError);
      }
    },
    [clearSelection, refreshDetail, reportError],
  );

  const applyBootstrap = useCallback(
    (next: BootstrapData) => {
      // Concurrent refreshes (SSE, resume, a mutation) can resolve out of order. Bootstrap
      // carries the server's clock, so a read that started before one already applied
      // must not overwrite it and clear a selection the newer read kept.
      const applied = appliedServerTime.current;
      if (applied && next.serverTime < applied) return false;
      appliedServerTime.current = next.serverTime;
      dataRef.current = next;
      confirmedAt.current = Date.now();
      setData(next);
      setUnreachable(false);
      // A read that landed is the only thing allowed to uncover a revealed page now: the
      // list on screen describes sessions the server says still exist.
      setConfirming(false);
      reconcileSelection(next);
      return true;
    },
    [reconcileSelection],
  );

  const refreshBootstrap = useCallback(async (): Promise<BootstrapData> => {
    // Several sources can ask for state at once (stream revision, transcript writes, a
    // resume). Sharing one request keeps a burst from turning into one scan per trigger.
    const inFlight = bootstrapRequest.current;
    if (inFlight) return inFlight;
    const pending = (async () => {
      try {
        const next = await api.bootstrap();
        applyBootstrap(next);
        return next;
      } finally {
        bootstrapRequest.current = undefined;
      }
    })();
    bootstrapRequest.current = pending;
    return pending;
  }, [applyBootstrap]);

  const refreshAll = useCallback(async () => {
    // Bootstrap first: it reconciles the selection, and fetching detail for the old copy
    // of a session that no longer exists would only produce a spurious error.
    await refreshBootstrap();
    const current = selectedRef.current;
    if (current) await refreshDetail(current);
  }, [refreshBootstrap, refreshDetail]);

  const refreshAfterResume = useCallback(
    async (revealed = false) => {
      if (resumeRefreshRunning.current) return;
      resumeRefreshRunning.current = true;
      clearTimeout(resumeRetryTimer.current);
      resumeRetryTimer.current = undefined;
      try {
        await refreshAll();
        // A read that settled is enough to uncover the screen even if its payload was the
        // older of two in-flight replies (a newer copy is what is on screen then).
        setConfirming(false);
        resumeRetryAttempt.current = 0;
      } catch (cause) {
        reportError(cause);
        // A reveal whose read failed cannot vouch for anything on screen: the sessions
        // that ended (or started) during the sleep are exactly what is missing, so cover
        // the frozen list instead of leaving it to look current.
        if (revealed) setConfirming(true);
        // A resumed phone often becomes visible before Tailscale has finished reconnecting.
        // A single failed fetch would leave the frozen list on screen until an unrelated
        // event, so keep retrying while the page is visible.
        if (!isConnectionError(cause) || document.visibilityState === 'hidden') return;
        const attempt = resumeRetryAttempt.current + 1;
        if (attempt > RESUME_RETRY_LIMIT) return;
        resumeRetryAttempt.current = attempt;
        resumeRetryTimer.current = setTimeout(() => {
          void refreshAfterResume(revealed);
        }, resumeRetryDelay(attempt));
      } finally {
        resumeRefreshRunning.current = false;
      }
    },
    [refreshAll, reportError],
  );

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
      const latest = dataRef.current;
      const session = latest ? findSession(latest, sessionId) : undefined;
      if (session) void openSession(session, false);
      else clearSelection();
    };
    window.addEventListener('popstate', followHistory);
    return () => window.removeEventListener('popstate', followHistory);
  }, [clearSelection, openSession]);

  // A notification click asks the app to show that session. The service worker posts a
  // message (it cannot touch the DOM), while the page-constructor fallback fires an
  // event, so both paths land here.
  useEffect(() => {
    const open = (sessionId: string) => {
      const latest = dataRef.current;
      const session = latest ? findSession(latest, sessionId) : undefined;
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
  }, [openSession]);

  // Event-driven refreshes are coalesced: Pi writes its transcript continuously while it
  // works, and the stream also reports changes to sessions nobody is looking at.
  const bootstrapRefreshes = useMemo(
    () =>
      new RefreshScheduler({
        minIntervalMs: BOOTSTRAP_REFRESH_INTERVAL_MS,
        run: async () => {
          await refreshBootstrap();
        },
        onError: reportError,
      }),
    [refreshBootstrap, reportError],
  );
  const detailRefreshes = useMemo(
    () =>
      new RefreshScheduler({
        minIntervalMs: DETAIL_REFRESH_INTERVAL_MS,
        run: async () => {
          const current = selectedRef.current;
          if (current) await refreshDetail(current);
        },
        onError: reportError,
      }),
    [refreshDetail, reportError],
  );
  useEffect(
    () => () => {
      bootstrapRefreshes.cancel();
      detailRefreshes.cancel();
      detailRequest.current?.abort();
    },
    [bootstrapRefreshes, detailRefreshes],
  );

  useEffect(
    () =>
      subscribe(
        () => {
          // The poll only proves something changed; the session list plus the reconciled
          // selection decide whether the transcript itself needs another read.
          bootstrapRefreshes.request();
        },
        (path) => {
          const current = selectedRef.current;
          if (current?.path === path) detailRefreshes.request(TRANSCRIPT_SETTLE_MS);
          bootstrapRefreshes.request(TRANSCRIPT_SETTLE_MS);
        },
        setStreamConnected,
        () => {
          void refreshAfterResume();
        },
      ),
    [bootstrapRefreshes, detailRefreshes, refreshAfterResume, reportError, setStreamConnected],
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
      // Anything older than the trust window is hidden before it can be mistaken for the
      // current session list; the read either uncovers it or reports the connection.
      const last = confirmedAt.current;
      if (last === undefined || Date.now() - last >= TRUSTED_STATE_AGE_MS) setConfirming(true);
      void refreshAfterResume(true);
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

  // A resume that never reports itself still must not keep a frozen list: while the page is
  // visible, re-read state whenever what it shows has gone unconfirmed for too long.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const last = confirmedAt.current;
      if (last !== undefined && Date.now() - last < TRUSTED_STATE_AGE_MS) return;
      resumeRetryAttempt.current = 0;
      void refreshAfterResume();
    }, FRESHNESS_WATCHDOG_MS);
    return () => clearInterval(timer);
  }, [refreshAfterResume]);

  useEffect(() => {
    if (!newOpen && !settingsOpen) return;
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
  }, [newOpen, settingsOpen]);

  useEffect(() => {
    if (!newOpen) return;
    let cancelled = false;
    void api
      .settings()
      .then((result) => {
        if (!cancelled) setSettingsDefaults(result.defaults);
      })
      // The configured default only improves the placeholder; failure leaves it generic.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [newOpen]);

  useEffect(() => {
    if (!settingsOpen) return;
    let cancelled = false;
    setSettingsDefaults(undefined);
    setSettingsInfo(undefined);
    void api
      .settings()
      .then((result) => {
        if (cancelled) return;
        setSettingsDefaults(result.defaults);
        // A stale backend may omit `info`; the dialog still opens and hides the subagent editor
        // and read-only settings view.
        setSettingsInfo(result.info ?? undefined);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setSettingsOpen(false);
        reportError(cause);
      });
    return () => {
      cancelled = true;
    };
  }, [settingsOpen, reportError]);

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

  const createRepository = async (input: CreateRepositoryInput): Promise<ProjectInfo> => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.createRepository(input);
      const dataNow = await api.bootstrap();
      applyBootstrap(dataNow);
      return result.project;
    } catch (cause) {
      setError(errorMessage(cause));
      throw cause;
    } finally {
      setBusy(false);
    }
  };

  const saveSettings = async (input: UpdatePiSettingsInput) => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.updateSettings(input);
      setSettingsDefaults(result.defaults);
      // A stale backend only returns `{ defaults }`; keep that readable while applying the
      // full response when the backend supports editable subagent settings.
      if (result.info) setSettingsInfo(result.info);
      setSettingsOpen(false);
    } catch (cause) {
      reportError(cause);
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

  // Deletion removes the conversation and any managed workspace, so the card must be re-read:
  // refreshAll drops the row entirely and reconciles a selection that pointed at it.
  const remove = async (session: SessionSummary) => {
    setBusy(true);
    setError(undefined);
    try {
      if ((await deleteSessionWithConfirm(session)) === 'cancelled') return;
      await refreshAll();
    } catch (cause) {
      reportError(cause);
    } finally {
      setBusy(false);
    }
  };

  // Bulk cleanup reuses single-session deletion on the server. The dialog owns the selection
  // and per-session outcome, so API refusals propagate to it; a refresh failure after a
  // successful cleanup is reported separately instead of being mistaken for a failed delete.
  const cleanupSessions = async (
    paths: string[],
    discard = false,
  ): Promise<SessionCleanupResult> => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.cleanupSessions(paths, discard);
      try {
        await refreshAll();
      } catch (cause) {
        reportError(cause);
      }
      return result;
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

  // A reveal hiding a frozen screen: the sessions it lists may have ended while the page was
  // suspended, so the loader takes the place of the old list until a read vouches for it.
  if (data && confirming) {
    return (
      <main className="loading-screen" aria-busy="true">
        <img className="brand-mark" src="/icons/icon-192.png" alt="" />
        <h1>hurrdurr</h1>
        <p>{unreachable ? UNREACHABLE_MESSAGE : 'Checking your sessions for changes…'}</p>
        {unreachable && (
          <button className="primary-button" type="button" onClick={retryConnection}>
            Retry
          </button>
        )}
      </main>
    );
  }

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
            onSettings={() => setSettingsOpen(true)}
            onOpen={openSession}
            onResume={resume}
            onArchive={(session) => void archive(session)}
            onDelete={(session) => void remove(session)}
            onCleanup={() => setCleanupOpen(true)}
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
          onSettings={() => setSettingsOpen(true)}
          onOpen={openSession}
          onResume={resume}
          onArchive={(session) => void archive(session)}
          onDelete={(session) => void remove(session)}
          onCleanup={() => setCleanupOpen(true)}
        />
      ) : (
        <main className="loading-screen">
          <img className="brand-mark" src="/icons/icon-192.png" alt="" />
          <h1>hurrdurr</h1>
          <p>
            {initializing
              ? 'Connecting to your private workspace…'
              : unreachable
                ? UNREACHABLE_MESSAGE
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
          defaultModel={settingsDefaults?.model ?? undefined}
          busy={busy}
          onCancel={() => setNewOpen(false)}
          onCreate={create}
          onCreateRepository={createRepository}
          loadCommands={api.projectCommands}
        />
      )}
      {cleanupOpen && data && (
        <CleanupSessionsDialog
          sessions={data.historicalSessions}
          projects={data.projects}
          busy={busy}
          onCancel={() => {
            if (!busy) setCleanupOpen(false);
          }}
          onCleanup={cleanupSessions}
        />
      )}
      {settingsOpen && (
        <SettingsDialog
          models={models}
          defaults={settingsDefaults}
          info={settingsInfo}
          busy={busy}
          onCancel={() => {
            if (!busy) setSettingsOpen(false);
          }}
          onSave={(input) => void saveSettings(input)}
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
