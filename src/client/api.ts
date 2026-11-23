import type {
  BootstrapData,
  CreateSessionInput,
  ModelInfo,
  MutationResult,
  PromptAttachment,
  ServerEvent,
  SessionDetail,
  SessionDiff,
  SessionSummary,
  SessionWorkspaceInfo,
} from '../shared/types';

interface ApiErrorBody {
  error?: { code?: string; message?: string };
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code = 'request_failed',
    readonly status = 500,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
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

export const api = {
  bootstrap: () => request<BootstrapData>('/api/bootstrap'),
  models: () => request<{ models: ModelInfo[] }>('/api/models'),
  liveDetail: (session: SessionSummary) => {
    if (!session.paneId) throw new ApiError('Live session has no pane ID.', 'invalid_session', 400);
    const query = session.path ? `?expectedPath=${encodeURIComponent(session.path)}` : '';
    return request<SessionDetail>(
      `/api/sessions/live/${encodeURIComponent(session.paneId)}${query}`,
    );
  },
  historyDetail: (path: string) =>
    request<SessionDetail>(`/api/sessions/history?path=${encodeURIComponent(path)}`),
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
  archiveWorkspace: (session: SessionSummary) => {
    if (session.kind !== 'history' || !session.path) {
      throw new ApiError('Close the session before archiving it.', 'workspace_active', 409);
    }
    return request<{ workspace: SessionWorkspaceInfo }>(
      '/api/sessions/history/workspace/archive',
      post({ path: session.path }),
    );
  },
  deleteWorkspace: (session: SessionSummary, discard: boolean) => {
    if (session.kind !== 'history' || !session.path) {
      throw new ApiError('Close the session before deleting it.', 'workspace_active', 409);
    }
    return request<MutationResult>('/api/sessions/history/workspace/delete', {
      method: 'POST',
      body: JSON.stringify({ path: session.path, confirm: true, discard }),
    });
  },
  create: (input: CreateSessionInput) =>
    request<MutationResult & { paneId: string }>('/api/sessions', post(input)),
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
};

export function subscribe(
  onSessionsChanged: () => void,
  onTranscriptChanged: (path: string) => void,
): () => void {
  const source = new EventSource('/api/events');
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
