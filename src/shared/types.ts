export type AgentStatus = 'idle' | 'working' | 'blocked' | 'done' | 'error' | 'unknown';

export interface ProjectInfo {
  name: string;
  path: string;
}

export interface SessionSummary {
  id: string;
  kind: 'live' | 'history';
  sessionId?: string;
  path?: string;
  paneId?: string;
  workspaceLabel?: string;
  name: string;
  cwd: string;
  repositoryName?: string;
  preview: string;
  messageCount: number;
  modified: string;
  status?: AgentStatus;
  mapping?: 'mapped' | 'unmapped' | 'ambiguous';
  /** Present only while detached subagent work is active for this live session. */
  asyncRuns?: SessionAsyncWork;
  /** Present only when the session owns a Hurrdurr-managed Git worktree. */
  workspace?: SessionWorkspaceState;
}

export interface SessionWorkspaceState {
  archived: boolean;
}

export interface BootstrapData {
  projectsRoot: string;
  projects: ProjectInfo[];
  liveSessions: SessionSummary[];
  historicalSessions: SessionSummary[];
  serverTime: string;
}

export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  totalTokens: number;
  cost: number;
}

export interface ContextUsage {
  tokens: number | null;
  contextWindow: number;
  percent: number | null;
}

export interface SessionStats {
  model?: string;
  thinkingLevel?: string;
  usage: UsageTotals;
  contextUsage?: ContextUsage;
}

export interface PromptAttachment {
  name: string;
  mimeType: string;
  data: string;
}

export interface TextContent {
  type: 'text';
  text: string;
}

export interface ThinkingContent {
  type: 'thinking';
  text: string;
}

export interface ImageContent {
  type: 'image';
  /** Content-addressed ID; the client loads the bytes from `/api/images/:imageId`. */
  imageId: string;
  mimeType: string;
}

export type DisplayContent = TextContent | ThinkingContent | ImageContent;

export interface MessageItem {
  id: string;
  type: 'message';
  role: 'user' | 'assistant' | 'custom' | 'compaction' | 'branchSummary';
  content: DisplayContent[];
  timestamp: number;
  stopReason?: string;
  errorMessage?: string;
  customType?: string;
  details?: unknown;
}

export interface ToolItem {
  id: string;
  type: 'tool';
  callId: string;
  name: string;
  arguments: Record<string, unknown>;
  timestamp: number;
  status: 'running' | 'completed' | 'error';
  result?: DisplayContent[];
  details?: unknown;
  isError?: boolean;
}

export interface BashItem {
  id: string;
  type: 'bash';
  command: string;
  output: string;
  exitCode?: number;
  cancelled: boolean;
  truncated: boolean;
  timestamp: number;
}

export type TranscriptItem = MessageItem | ToolItem | BashItem;

/** One vocabulary for detached subagent activity, shared by the server reader and the UI. */
export type SubagentActivityState =
  | 'queued'
  | 'running'
  | 'paused'
  | 'attention'
  | 'partial'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'unknown';

/** Bounded plain-text contents of a completed worker's output artifact file. */
export interface SubagentOutputArtifact {
  text: string;
  truncated: boolean;
  bytes: number;
}

export interface SubagentStepActivity {
  key: string;
  /** Backing run id for this step, when the run-state artifact records one. */
  runId?: string;
  label: string;
  agent?: string;
  state: SubagentActivityState;
  currentTool?: string;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  turnCount?: number;
  tokens?: number;
  costUsd?: number;
  note?: string;
  /** Bounded delegated prompt for a live step when the run-state artifact records one. */
  prompt?: string;
  /** Serialized final structured output captured from pi-subagents, when present. */
  structuredOutput?: string;
  children?: SubagentStepActivity[];
}

export interface SubagentRunActivity {
  runId: string;
  label?: string;
  mode?: string;
  state: SubagentActivityState;
  startedAt?: number;
  lastUpdate?: number;
  endedAt?: number;
  durationMs?: number;
  turnCount?: number;
  tokens?: number;
  costUsd?: number;
  currentStep?: number;
  currentTool?: string;
  lastActivityAt?: number;
  note?: string;
  /** Serialized final structured output captured from pi-subagents, when present. */
  structuredOutput?: string;
  steps: SubagentStepActivity[];
  observed: 'reported' | 'unavailable';
}

export interface SubagentActivity {
  runs: SubagentRunActivity[];
  /** Output artifact contents keyed by run id; paths never leave the server. */
  artifacts?: Record<string, SubagentOutputArtifact>;
  /** Final structured output text keyed by run id (workflow children included). */
  structuredOutputs?: Record<string, string>;
  /**
   * Bounded delegated prompts for live steps, keyed by the step's child run id (falling back
   * to the owning run id). Paths never leave the server.
   */
  prompts?: Record<string, string>;
}

/** Detached work owned by a session, independent of its interactive Pi turn status. */
export interface SessionAsyncWork {
  active: number;
}

export interface ApprovalView {
  text: string;
  truncated: boolean;
  revision: number;
}

export interface SessionDetail {
  summary: SessionSummary;
  items: TranscriptItem[];
  stats: SessionStats;
  approval?: ApprovalView;
  subagentActivity?: SubagentActivity;
}

export interface SessionWorkspaceInfo {
  projectPath: string;
  worktreePath: string;
  branch: string;
  archived: boolean;
}

export interface SessionDiff {
  patch: string;
  truncated: boolean;
  workspace: SessionWorkspaceInfo;
}

export interface CreateSessionInput {
  cwd: string;
  name?: string;
  model?: string;
  initialPrompt?: string;
  initialCommand?: RunSessionCommandInput;
}

export type RepositoryVisibility = 'private' | 'public';

export interface CreateRepositoryInput {
  name: string;
  visibility?: RepositoryVisibility;
}

/**
 * Pi thinking levels, ordered from the least to the most reasoning work. Pi clamps them
 * to what the selected model supports, so the UI offers the full set.
 */
export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/**
 * A live-session model/effort change. Both fields are optional because the dialog may
 * change either one, but at least one must be present.
 */
export interface ChangeSessionModelInput {
  model?: string;
  thinkingLevel?: ThinkingLevel;
}

/**
 * One selectable Pi model. `provider` and `id` mirror the identifiers accepted by
 * Pi's `--model provider/id` flag.
 */
export interface ModelInfo {
  provider: string;
  id: string;
}

/** Pi's global default model and thinking level, as exposed in Settings. */
export interface PiDefaults {
  /** Exact `provider/id` from the catalog, or null when no default is set. */
  model: string | null;
  thinkingLevel: ThinkingLevel | null;
}

/**
 * One per-agent `subagents.agentOverrides` update. Omitted fields stay unchanged, null
 * deletes a field, and explicit values replace it. `remove: true` deletes the whole
 * override and cannot be combined with field changes.
 */
export interface UpdatePiSubagentOverrideInput {
  agent: string;
  model?: string | false | null;
  defaultProvider?: string | false | null;
  thinking?: ThinkingLevel | false | null;
  remove?: boolean;
}

/**
 * Partial update for Pi's global `subagents` block. Omitted fields stay unchanged and
 * null deletes a key; unknown keys and per-override extras are never written through
 * this input.
 */
export interface UpdatePiSubagentSettingsInput {
  defaultModel?: string | null;
  defaultProvider?: string | null;
  defaultThinking?: ThinkingLevel | null;
  maxThinking?: ThinkingLevel | null;
  disableThinking?: boolean;
  overrides?: UpdatePiSubagentOverrideInput[];
}

/**
 * Partial update for Settings; null clears a default, undefined leaves it unchanged.
 *
 * `PUT /api/settings` resolves with `PiSettingsResponse` (`{ defaults, info }`). The old
 * `{ defaults }` shape remains a readable prefix for stale clients, and new clients
 * tolerate a stale backend whose response omits `info`.
 */
export interface UpdatePiSettingsInput {
  defaultModel?: string | null;
  defaultThinkingLevel?: ThinkingLevel | null;
  subagents?: UpdatePiSubagentSettingsInput;
}

/** JSON-safe setting value; credential-looking entries are replaced before transport. */
export type PiSettingValue =
  string | number | boolean | null | PiSettingValue[] | { [key: string]: PiSettingValue };

/** One read-only settings entry, preserving Pi's key spelling and file order. */
export interface PiSettingEntry {
  key: string;
  value: PiSettingValue;
}

/** One `subagents.agentOverrides` entry projected for display. */
export interface PiSubagentOverride {
  agent: string;
  model: string | null;
  defaultProvider: string | null;
  thinking: string | false | null;
  extra: PiSettingEntry[];
}

/** Read-only projection of Pi's `subagents` settings block. */
export interface PiSubagentSettings {
  defaultModel: string | null;
  defaultProvider: string | null;
  defaultThinking: string | false | null;
  maxThinking: string | null;
  disableThinking: boolean;
  overrides: PiSubagentOverride[];
  extra: PiSettingEntry[];
}

/** Read-only view of Pi's global settings beyond the editable defaults. */
export interface PiSettingsInfo {
  subagents?: PiSubagentSettings;
  entries: PiSettingEntry[];
}

export interface PiSettingsResponse {
  defaults: PiDefaults;
  info: PiSettingsInfo;
}

export type SessionCommandSource = 'builtin' | 'prompt' | 'skill';
export type SessionCommandPolicy = 'run' | 'confirm' | 'unavailable';

/**
 * One Pi slash command as the PWA can safely offer it. The server owns both the
 * discovery catalog and the policy: unavailable commands are shown for orientation but
 * are never sent into Pi's terminal editor from the PWA.
 */
export interface SessionCommandInfo {
  name: string;
  description: string;
  argumentHint?: string;
  source: SessionCommandSource;
  policy: SessionCommandPolicy;
  /** Why an unavailable command cannot run here, or what confirming a command does. */
  reason?: string;
  confirmation?: string;
}

/** A structured command request; raw command-shaped prompt text is rejected. */
export interface RunSessionCommandInput {
  name: string;
  argument?: string;
  confirm?: boolean;
}

export interface ResumeSessionInput {
  path: string;
}

export interface MutationResult {
  ok: true;
  paneId?: string;
  message?: string;
}

/** Upper bound on sessions accepted by one user-initiated history cleanup request. */
export const MAX_SESSION_CLEANUP = 200;

export interface SessionCleanupSkip {
  path: string;
  code: string;
  message: string;
}

export interface SessionCleanupResult {
  deleted: string[];
  skipped: SessionCleanupSkip[];
}

export type ServerEvent =
  { type: 'ready' } | { type: 'sessions-changed' } | { type: 'transcript-changed'; path: string };
