import type {
  BootstrapData,
  ChangeSessionModelInput,
  CreateRepositoryInput,
  CreateSessionInput,
  ModelInfo,
  ProjectInfo,
  MutationResult,
  PiDefaults,
  PiSettingsResponse,
  PromptAttachment,
  RunSessionCommandInput,
  ServerEvent,
  SessionCleanupResult,
  SessionCommandInfo,
  SessionDetail,
  SessionDiff,
  SessionSummary,
  SessionWorkspaceInfo,
  UpdatePiSettingsInput,
} from '../shared/types';

interface ApiErrorBody {
  error?: { code?: string; message?: string };
}

/** Error code for a request that never reached the Hurrdurr backend. */
export const UNREACHABLE_ERROR_CODE = 'server_unreachable';
/** Error code for a device that reports no network connectivity at all. */
export const DEVICE_OFFLINE_ERROR_CODE = 'device_offline';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code = 'request_failed',
    readonly status = 500,
  ) {
    super(message);
  }
}

/**
 * Hurrdurr is only reachable over the tailnet, so a rejected fetch almost always means
 * the device is not connected to Tailscale. Say that instead of surfacing the opaque
 * browser failure ("Failed to fetch") that reaches users today.
 */
function connectionError(): ApiError {
  const deviceOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  if (!deviceOnline) {
    return new ApiError(
      'This device is offline. Join a network and connect to Tailscale, then try again.',
      DEVICE_OFFLINE_ERROR_CODE,
      0,
    );
  }
  return new ApiError(
    'Hurrdurr could not reach its server, which means this device is probably not connected to Tailscale. Connect to your tailnet and try again.',
    UNREACHABLE_ERROR_CODE,
    0,
  );
}

/** True when a request failed because the server could not be reached at all. */
export function isConnectionError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === UNREACHABLE_ERROR_CODE || error.code === DEVICE_OFFLINE_ERROR_CODE)
  );
}

/** True for a request the app cancelled because a newer one superseded it. */
export function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

/**
 * A tailnet that is still reconnecting can black-hole a request: `fetch` then neither
 * resolves nor rejects, sometimes for minutes while the phone sits on a dead VPN route.
 * That is worse than a refusal, because the page shares one bootstrap read: a single hung
 * read freezes the whole refresh loop, including the re-read a resumed phone performs. So
 * the reads that drive that loop get a deadline, and a deadline reports the same
 * "unreachable" outcome as a refused connection.
 */
const BOOTSTRAP_DEADLINE_MS = 20_000;
/** Transcripts can be large, so the detail read gets more room than the session list. */
const DETAIL_DEADLINE_MS = 60_000;

interface Deadline {
  signal: AbortSignal;
  /** True when the deadline, rather than the caller, aborted the read. */
  expired: () => boolean;
  release: () => void;
}

/** Combines the caller's signal with a timer; either one aborts the read. */
function deadline(base: AbortSignal | undefined, ms: number): Deadline {
  const controller = new AbortController();
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    controller.abort();
  }, ms);
  const forward = () => controller.abort();
  if (base?.aborted) controller.abort();
  else base?.addEventListener('abort', forward, { once: true });
  return {
    signal: controller.signal,
    expired: () => expired,
    release: () => {
      clearTimeout(timer);
      base?.removeEventListener('abort', forward);
    },
  };
}

async function bounded<T>(
  ms: number,
  base: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const gate = deadline(base, ms);
  try {
    return await run(gate.signal);
  } catch (cause) {
    if (gate.expired()) throw connectionError();
    throw cause;
  } finally {
    gate.release();
  }
}

async function fetchResponse(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(path, {
      ...init,
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause;
    throw connectionError();
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetchResponse(path, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as ApiErrorBody;
    throw new ApiError(
      body.error?.message ?? `Request failed (${response.status}).`,
      body.error?.code,
      response.status,
    );
  }
  return (await response.json()) as T;
}

function post(body: unknown): RequestInit {
  return { method: 'POST', body: JSON.stringify(body) };
}

function isSessionDiff(value: unknown): value is SessionDiff {
  if (!value || typeof value !== 'object') return false;
  const diff = value as Partial<SessionDiff>;
  const workspace = diff.workspace;
  return (
    typeof diff.patch === 'string' &&
    typeof diff.truncated === 'boolean' &&
    !!workspace &&
    typeof workspace.projectPath === 'string' &&
    typeof workspace.worktreePath === 'string' &&
    typeof workspace.branch === 'string' &&
    typeof workspace.archived === 'boolean'
  );
}

async function sessionDiffRequest(path: string): Promise<SessionDiff> {
  const diff = await request<unknown>(path);
  if (!isSessionDiff(diff)) {
    throw new ApiError(
      'The Hurrdurr server returned an incompatible diff response. Restart the Hurrdurr service to update the backend.',
      'incompatible_diff_response',
      502,
    );
  }
  return diff;
}

export interface PushSubscriptionBody {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export const api = {
  bootstrap: (signal?: AbortSignal) =>
    bounded(BOOTSTRAP_DEADLINE_MS, signal, (read) =>
      request<BootstrapData>('/api/bootstrap', { signal: read }),
    ),
  models: () => request<{ models: ModelInfo[] }>('/api/models'),
  settings: () => request<PiSettingsResponse>('/api/settings'),
  updateSettings: (input: UpdatePiSettingsInput) =>
    request<{ defaults: PiDefaults }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  projectCommands: (cwd: string) =>
    request<{ commands: SessionCommandInfo[] }>(
      `/api/projects/commands?path=${encodeURIComponent(cwd)}`,
    ),
  commands: (session: SessionSummary) => {
    if (!session.paneId) throw new ApiError('Live session has no pane ID.', 'invalid_session', 400);
    const query = session.path ? `?expectedPath=${encodeURIComponent(session.path)}` : '';
    return request<{ commands: SessionCommandInfo[] }>(
      `/api/sessions/live/${encodeURIComponent(session.paneId)}/commands${query}`,
    );
  },
  runCommand: (session: SessionSummary, input: RunSessionCommandInput) =>
    request<MutationResult>(
      `/api/sessions/live/${encodeURIComponent(session.paneId ?? '')}/command`,
      post({ ...input, expectedPath: session.path }),
    ),
  liveDetail: (session: SessionSummary, signal?: AbortSignal) => {
    if (!session.paneId) throw new ApiError('Live session has no pane ID.', 'invalid_session', 400);
    const paneId = session.paneId;
    const query = session.path ? `?expectedPath=${encodeURIComponent(session.path)}` : '';
    return bounded(DETAIL_DEADLINE_MS, signal, (read) =>
      request<SessionDetail>(`/api/sessions/live/${encodeURIComponent(paneId)}${query}`, {
        signal: read,
      }),
    );
  },
  historyDetail: (path: string, signal?: AbortSignal) =>
    bounded(DETAIL_DEADLINE_MS, signal, (read) =>
      request<SessionDetail>(`/api/sessions/history?path=${encodeURIComponent(path)}`, {
        signal: read,
      }),
    ),
  sessionDiff: (session: SessionSummary) => {
    if (session.kind === 'history') {
      if (!session.path) throw new ApiError('History session has no path.', 'invalid_session', 400);
      return sessionDiffRequest(
        `/api/sessions/history/diff?path=${encodeURIComponent(session.path)}`,
      );
    }
    if (!session.paneId) throw new ApiError('Live session has no pane ID.', 'invalid_session', 400);
    const query = session.path ? `?expectedPath=${encodeURIComponent(session.path)}` : '';
    return sessionDiffRequest(
      `/api/sessions/live/${encodeURIComponent(session.paneId)}/diff${query}`,
    );
  },
  archiveWorkspace: (session: SessionSummary, discardIgnored = false) => {
    if (session.kind !== 'history' || !session.path) {
      throw new ApiError('Close the session before archiving it.', 'workspace_active', 409);
    }
    return request<{ workspace: SessionWorkspaceInfo }>(
      '/api/sessions/history/workspace/archive',
      post({ path: session.path, confirm: true, discardIgnored }),
    );
  },
  deleteSession: (session: SessionSummary, discard: boolean) => {
    if (session.kind !== 'history' || !session.path) {
      throw new ApiError('Close the session before deleting it.', 'session_active', 409);
    }
    return request<MutationResult>('/api/sessions/history/delete', {
      method: 'POST',
      body: JSON.stringify({ path: session.path, confirm: true, discard }),
    });
  },
  cleanupSessions: (paths: string[], discard = false) =>
    request<SessionCleanupResult>(
      '/api/sessions/history/cleanup',
      post({ paths, confirm: true, discard }),
    ),
  create: (input: CreateSessionInput) =>
    request<MutationResult & { paneId: string }>('/api/sessions', post(input)),
  createRepository: (input: CreateRepositoryInput) =>
    request<MutationResult & { project: ProjectInfo }>('/api/projects', post(input)),
  resume: (path: string) =>
    request<MutationResult & { paneId: string }>('/api/sessions/resume', post({ path })),
  prompt: (session: SessionSummary, text: string, attachments: PromptAttachment[] = []) =>
    request<MutationResult>(
      `/api/sessions/live/${encodeURIComponent(session.paneId ?? '')}/prompt`,
      post({
        text,
        ...(attachments.length > 0 ? { attachments } : {}),
        expectedPath: session.path,
      }),
    ),
  rename: (session: SessionSummary, name: string) =>
    request<MutationResult>(
      `/api/sessions/live/${encodeURIComponent(session.paneId ?? '')}/name`,
      post({ name, expectedPath: session.path }),
    ),
  changeModel: (session: SessionSummary, input: ChangeSessionModelInput) =>
    request<MutationResult>(
      `/api/sessions/live/${encodeURIComponent(session.paneId ?? '')}/model`,
      post({ ...input, expectedPath: session.path }),
    ),
  stop: (session: SessionSummary) =>
    request<MutationResult>(
      `/api/sessions/live/${encodeURIComponent(session.paneId ?? '')}/stop`,
      post({ expectedPath: session.path }),
    ),
  keys: (session: SessionSummary, keys: string[]) =>
    request<MutationResult>(
      `/api/sessions/live/${encodeURIComponent(session.paneId ?? '')}/keys`,
      post({ keys, expectedPath: session.path }),
    ),
  close: (session: SessionSummary) =>
    request<MutationResult>(
      `/api/sessions/live/${encodeURIComponent(session.paneId ?? '')}/close`,
      post({ confirm: true, expectedPath: session.path }),
    ),
  push: {
    key: () => request<{ publicKey: string }>('/api/push/key'),
    subscribe: (subscription: PushSubscriptionBody) =>
      request<{ id: string }>('/api/push/subscriptions', post(subscription)),
    unsubscribe: (endpoint: string) =>
      request<{ removed: boolean }>('/api/push/subscriptions', {
        method: 'DELETE',
        body: JSON.stringify({ endpoint }),
      }),
    /** Device-side milestone for troubleshooting; failures are never user-facing. */
    event: (kind: string, detail?: string) =>
      request<{ ok: boolean }>(
        '/api/push/events',
        post({ ...(detail ? { kind, detail } : { kind }), at: new Date().toISOString() }),
      ),
  },
};

export function subscribe(
  onSessionsChanged: () => void,
  onTranscriptChanged: (path: string) => void,
  onConnectionChange?: (connected: boolean) => void,
  onOpen?: () => void,
): () => void {
  const source = new EventSource('/api/events');
  source.onopen = () => {
    onConnectionChange?.(true);
    // The server re-baselines silently on every connection: its first revision poll
    // emits nothing, so a page that was suspended across a status change would keep the
    // stale snapshot it froze with. Re-read state on every open, including the first.
    onOpen?.();
  };
  // Fired both when the tailnet connection drops and while the browser retries it; the
  // stream reconnects on its own, so this only needs to drive a "not connected" notice.
  source.onerror = () => onConnectionChange?.(false);
  source.onmessage = (message) => {
    let event: ServerEvent;
    try {
      event = JSON.parse(message.data as string) as ServerEvent;
    } catch {
      // A malformed frame must not tear down the live-update stream; ignore it and keep
      // listening for the next one.
      return;
    }
    if (event.type === 'sessions-changed') onSessionsChanged();
    if (event.type === 'transcript-changed') onTranscriptChanged(event.path);
  };
  return () => source.close();
}
