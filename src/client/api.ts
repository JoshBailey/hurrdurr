import type {
  BootstrapData,
  CreateSessionInput,
  MutationResult,
  ServerEvent,
  SessionDetail,
  SessionSummary,
  WorkingTreeDiff,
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

export const api = {
  bootstrap: () => request<BootstrapData>('/api/bootstrap'),
  liveDetail: (session: SessionSummary) => {
    if (!session.paneId) throw new ApiError('Live session has no pane ID.', 'invalid_session', 400);
    const query = session.path ? `?expectedPath=${encodeURIComponent(session.path)}` : '';
    return request<SessionDetail>(
      `/api/sessions/live/${encodeURIComponent(session.paneId)}${query}`,
    );
  },
  historyDetail: (path: string) =>
    request<SessionDetail>(`/api/sessions/history?path=${encodeURIComponent(path)}`),
  workingTreeDiff: (session: SessionSummary) => {
    if (session.kind === 'history') {
      throw new ApiError(
        'Working tree diffs are available only for live sessions.',
        'invalid_session',
        400,
      );
    }
    if (!session.paneId) throw new ApiError('Live session has no pane ID.', 'invalid_session', 400);
    const query = session.path ? `?expectedPath=${encodeURIComponent(session.path)}` : '';
    return request<WorkingTreeDiff>(
      `/api/sessions/live/${encodeURIComponent(session.paneId)}/diff${query}`,
    );
  },
  create: (input: CreateSessionInput) =>
    request<MutationResult & { paneId: string }>('/api/sessions', post(input)),
  resume: (path: string) =>
    request<MutationResult & { paneId: string }>('/api/sessions/resume', post({ path })),
  prompt: (session: SessionSummary, text: string) =>
    request<MutationResult>(
      `/api/sessions/live/${encodeURIComponent(session.paneId ?? '')}/prompt`,
      post({ text, expectedPath: session.path }),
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
    const event = JSON.parse(message.data as string) as ServerEvent;
    if (event.type === 'sessions-changed') onSessionsChanged();
    if (event.type === 'transcript-changed') onTranscriptChanged(event.path);
  };
  return () => source.close();
}
