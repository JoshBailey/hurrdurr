import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path';

import type {
  SubagentActivity,
  SubagentActivityState,
  SubagentOutputArtifact,
  SubagentRunActivity,
  SubagentStepActivity,
  TranscriptItem,
} from '../shared/types';

const RUN_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ACTIVE_RUNS_DIR = '.active-runs';
const TOOL_CALLS_DIR = 'tool-calls';
const MAX_RUNS = 10;
const MAX_STEPS = 50;
const MAX_NODES = 100;
const MAX_STRING = 200;
const MAX_STATUS_BYTES = 512 * 1024;
const MAX_CACHE_ENTRIES = 256;
/** Per-file and per-response bounds for completed worker output artifacts. */
const MAX_ARTIFACT_BYTES = 64 * 1024;
const MAX_ARTIFACT_TOTAL_BYTES = 256 * 1024;
const MAX_ARTIFACT_FILES = 32;
const MAX_STRUCTURED_FILES = 64;
const MAX_STRUCTURED_CHARS = 64 * 1024;
/** pi-subagents persists this placeholder instead of the delegated task text. */
const PROMPT_REDACTED = '[prompt redacted]';
/**
 * Live step prompt bounds: 16 KiB of text extracted from the first 64 KiB of a child session,
 * at most 64 distinct child sessions read, and 256 KiB of prompt text per response.
 */
const MAX_PROMPT_CHARS = 16 * 1024;
const MAX_PROMPT_FILE_BYTES = 64 * 1024;
const MAX_PROMPT_FILES = MAX_STRUCTURED_FILES;
const MAX_PROMPT_TOTAL_CHARS = 256 * 1024;
const MAX_PROMPT_PATH_CHARS = 4096;

/**
 * pi-subagents writes `status.state` (and step `status`) values that predate this
 * vocabulary. `pending` is the queued phase, `complete`/`completed` and
 * `rejected`/`failed` are synonyms, and anything unknown stays `unknown` so a newer
 * Pi-subagents version never produces an error or a guessed active state.
 */
const STATUS_STATES: Record<string, SubagentActivityState> = {
  queued: 'queued',
  pending: 'queued',
  running: 'running',
  paused: 'paused',
  complete: 'completed',
  completed: 'completed',
  partial: 'partial',
  failed: 'failed',
  rejected: 'failed',
  stopped: 'stopped',
};

interface LocatedStatus {
  path: string;
  mtimeMs: number;
  size: number;
}

interface CachedRun {
  signature: string;
  run: SubagentRunActivity;
  sessionId?: string;
  parentRunId?: string;
  promptSources?: LivePromptStep[];
  costSummary?: SubagentCostTotals;
}

/** Input/output token and dollar totals pi-subagents records for a run or step. */
export interface SubagentCostTotals {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

/** Server-internal per-run cost aggregate used to fold uncounted async usage into session stats. */
export interface SubagentRunCost extends SubagentCostTotals {
  runId: string;
  parentWorkflowRunId?: string;
}

/** Live step fields needed to resolve a delegated prompt; paths never leave the reader. */
interface LivePromptStep {
  runId?: string;
  description?: string;
  sessionFile?: string;
}

interface CachedPrompt {
  signature: string;
  prompt?: string;
}

/**
 * Projected states that mean a detached run is still live. Markers left behind by a killed
 * runner prove nothing on their own, so counting reconciles them against this set.
 */
const LIVE_DETACHED_STATES = new Set<SubagentActivityState>([
  'queued',
  'running',
  'paused',
  'attention',
]);

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;
}

/** Bounds every string that leaves the reader (labels, tools, notes, ids). */
function clip(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > MAX_STRING ? trimmed.slice(0, MAX_STRING) : trimmed;
}

/** Internal session keys are matched against real paths, so never truncate them. */
function rawString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function mapState(value: unknown): SubagentActivityState {
  return typeof value === 'string' ? (STATUS_STATES[value] ?? 'unknown') : 'unknown';
}

/**
 * Structured output is the agent's final machine-readable result (for example a reviewer's
 * verdict and findings). Keep it as text and bounded; it is result content, not metadata.
 */
function structuredOutputText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  let output: string;
  if (typeof value === 'string') {
    output = value.trim();
  } else {
    try {
      output = JSON.stringify(value, null, 2) ?? '';
    } catch {
      return undefined;
    }
  }
  if (!output) return undefined;
  return output.length > MAX_STRUCTURED_CHARS ? output.slice(0, MAX_STRUCTURED_CHARS) : output;
}

function boundedPrompt(value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > MAX_PROMPT_CHARS ? trimmed.slice(0, MAX_PROMPT_CHARS) : trimmed;
}

/** Bounds delegated prompt text; `[prompt redacted]` is a placeholder, not a prompt. */
function promptText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed === PROMPT_REDACTED) return undefined;
  return boundedPrompt(trimmed);
}

/**
 * Reads one pi-subagents `totalCost` CostSummary (`{inputTokens, outputTokens, costUsd}`).
 * Only finite, non-negative values count, and an all-zero summary is no summary at all:
 * pi-subagents only writes `totalCost` once a result reports real usage.
 */
function costSummaryOf(value: unknown): SubagentCostTotals | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const nonNegative = (field: string): number => {
    const amount = finiteNumber(record[field]);
    return amount !== undefined && amount >= 0 ? amount : 0;
  };
  const summary = {
    inputTokens: nonNegative('inputTokens'),
    outputTokens: nonNegative('outputTokens'),
    costUsd: nonNegative('costUsd'),
  };
  return summary.inputTokens > 0 || summary.outputTokens > 0 || summary.costUsd > 0
    ? summary
    : undefined;
}

/**
 * A run's own cost aggregate: the status-level `totalCost` when present (pi-subagents
 * writes it at completion as the sum of step results), otherwise the sum of the
 * per-step `totalCost` summaries for steps that have settled. Steps still running
 * carry no cost until they settle, so an in-flight run reports only finished steps.
 */
function runCostSummary(status: JsonRecord): SubagentCostTotals | undefined {
  const top = costSummaryOf(status.totalCost);
  if (top) return top;
  let total: SubagentCostTotals | undefined;
  const steps = Array.isArray(status.steps) ? status.steps : [];
  for (const value of steps) {
    const step = asRecord(value);
    const summary = step ? costSummaryOf(step.totalCost) : undefined;
    if (!summary) continue;
    total ??= { inputTokens: 0, outputTokens: 0, costUsd: 0 };
    total.inputTokens += summary.inputTokens;
    total.outputTokens += summary.outputTokens;
    total.costUsd += summary.costUsd;
  }
  return total;
}

/** Accepts either a bare token count or pi-subagents' structured `{ total }` usage. */
function tokenTotal(value: unknown): number | undefined {
  const direct = finiteNumber(value);
  if (direct !== undefined) return direct;
  return finiteNumber(asRecord(value)?.total);
}

function durationMs(
  source: JsonRecord,
  startedAt: number | undefined,
  endedAt: number | undefined,
): number | undefined {
  const explicit = finiteNumber(source.durationMs);
  if (explicit !== undefined) return explicit;
  if (startedAt !== undefined && endedAt !== undefined && endedAt >= startedAt) {
    return endedAt - startedAt;
  }
  return undefined;
}

function watchdogOf(source: JsonRecord): { attention: boolean; record?: JsonRecord } {
  const record = asRecord(source.watchdog);
  if (!record) return { attention: false };
  const phase = clip(record.phase);
  return { attention: phase === 'stale' || phase === 'failed', record };
}

function noteFrom(source: JsonRecord, watchdog: JsonRecord | undefined): string | undefined {
  return (
    clip(watchdog?.reason) ??
    clip(watchdog?.error) ??
    clip(source.error) ??
    clip(source.progressText)
  );
}

function stateWithAttention(
  base: SubagentActivityState,
  source: JsonRecord,
  watchdog: { attention: boolean },
): SubagentActivityState {
  return source.activityState === 'needs_attention' || watchdog.attention ? 'attention' : base;
}

function unavailableRun(runId: string): SubagentRunActivity {
  return {
    runId: clip(runId) ?? runId,
    state: 'unknown',
    steps: [],
    observed: 'unavailable',
  };
}

function projectStep(
  source: JsonRecord,
  index: number,
  budget: { remaining: number },
): SubagentStepActivity {
  const watchdog = watchdogOf(source);
  const startedAt = finiteNumber(source.startedAt);
  const endedAt = finiteNumber(source.endedAt);
  const key =
    clip(source.childId) ??
    clip(source.workflowKey) ??
    clip(source.key) ??
    clip(source.runId) ??
    `step:${index}`;
  const label =
    clip(source.label) ?? clip(source.sessionName) ?? clip(source.agent) ?? `Step ${index + 1}`;
  const note = noteFrom(source, watchdog.record);
  const state = stateWithAttention(mapState(source.status), source, watchdog);
  // Terminal and unknown steps never project a prompt, even if a real description remains.
  const prompt = LIVE_DETACHED_STATES.has(state) ? promptText(source.description) : undefined;
  const structuredOutput = structuredOutputText(source.structuredOutput);
  const stepCost = costSummaryOf(source.totalCost);
  budget.remaining -= 1;

  const children: SubagentStepActivity[] = [];
  const rawChildren = Array.isArray(source.children) ? source.children : [];
  for (const [childIndex, value] of rawChildren.entries()) {
    if (budget.remaining <= 0) break;
    const child = asRecord(value);
    if (!child) continue;
    children.push(projectChild(child, childIndex, budget));
  }

  return {
    key,
    ...(clip(source.runId) ? { runId: clip(source.runId) } : {}),
    label,
    ...(clip(source.agent) ? { agent: clip(source.agent) } : {}),
    state,
    ...(clip(source.currentTool) ? { currentTool: clip(source.currentTool) } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(endedAt !== undefined ? { endedAt } : {}),
    ...(durationMs(source, startedAt, endedAt) !== undefined
      ? { durationMs: durationMs(source, startedAt, endedAt) }
      : {}),
    ...(finiteNumber(source.turnCount) !== undefined
      ? { turnCount: finiteNumber(source.turnCount) }
      : {}),
    ...(tokenTotal(source.tokens) !== undefined ? { tokens: tokenTotal(source.tokens) } : {}),
    ...(stepCost ? { costUsd: stepCost.costUsd } : {}),
    ...(note ? { note } : {}),
    ...(prompt ? { prompt } : {}),
    ...(structuredOutput ? { structuredOutput } : {}),
    ...(children.length > 0 ? { children } : {}),
  };
}

/** Nested run children are projected exactly one level below their owning step. */
function projectChild(
  source: JsonRecord,
  index: number,
  budget: { remaining: number },
): SubagentStepActivity {
  const watchdog = watchdogOf(source);
  const startedAt = finiteNumber(source.startedAt);
  const endedAt = finiteNumber(source.endedAt);
  const key = clip(source.id) ?? clip(source.runId) ?? clip(source.childId) ?? `child:${index}`;
  const label = clip(source.label) ?? clip(source.sessionName) ?? clip(source.agent) ?? key;
  const note = noteFrom(source, watchdog.record);
  const structuredOutput = structuredOutputText(source.structuredOutput);
  const childCost = costSummaryOf(source.totalCost);
  budget.remaining -= 1;
  return {
    key,
    ...(clip(source.runId) ? { runId: clip(source.runId) } : {}),
    label,
    ...(clip(source.agent) ? { agent: clip(source.agent) } : {}),
    state: stateWithAttention(mapState(source.state), source, watchdog),
    ...(clip(source.currentTool) ? { currentTool: clip(source.currentTool) } : {}),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(endedAt !== undefined ? { endedAt } : {}),
    ...(durationMs(source, startedAt, endedAt) !== undefined
      ? { durationMs: durationMs(source, startedAt, endedAt) }
      : {}),
    ...(finiteNumber(source.turnCount) !== undefined
      ? { turnCount: finiteNumber(source.turnCount) }
      : {}),
    ...(tokenTotal(source.totalTokens ?? source.tokens) !== undefined
      ? { tokens: tokenTotal(source.totalTokens ?? source.tokens) }
      : {}),
    ...(childCost ? { costUsd: childCost.costUsd } : {}),
    ...(note ? { note } : {}),
    ...(structuredOutput ? { structuredOutput } : {}),
  };
}

/**
 * Projects pi-subagents' machine-readable `status.json` into the shared activity
 * contract. Only whitelisted metadata leaves the server: paths such as `cwd`,
 * `sessionFile`, `transcriptPath`, `asyncDir`, and `sessionRoot` are never read.
 */
function projectRun(runId: string, status: JsonRecord): SubagentRunActivity {
  const budget = { remaining: MAX_NODES };
  const rawSteps = Array.isArray(status.steps) ? status.steps : [];
  const steps: SubagentStepActivity[] = [];
  for (const [index, value] of rawSteps.entries()) {
    if (steps.length >= MAX_STEPS || budget.remaining <= 0) break;
    const source = asRecord(value);
    if (!source) continue;
    steps.push(projectStep(source, index, budget));
  }

  const statusWatchdog = watchdogOf(status);
  const attention =
    status.activityState === 'needs_attention' ||
    statusWatchdog.attention ||
    steps.some((step) => step.state === 'attention');
  const currentStep = finiteNumber(status.currentStep);
  const current = currentStep !== undefined ? steps[currentStep] : undefined;
  const startedAt = finiteNumber(status.startedAt);
  const endedAt = finiteNumber(status.endedAt);
  const runNote =
    noteFrom(status, statusWatchdog.record) ??
    (attention ? steps.find((step) => step.note)?.note : undefined);
  const label = clip(status.label) ?? clip(status.sessionName);
  const mode = clip(status.mode);
  const currentTool = clip(status.currentTool) ?? current?.currentTool;
  const runDuration = durationMs(status, startedAt, endedAt);
  const turnCount = finiteNumber(status.turnCount);
  const tokens = tokenTotal(status.totalTokens) ?? tokenTotal(status.tokens);
  const runCost = runCostSummary(status);
  const lastUpdate = finiteNumber(status.lastUpdate);
  const lastActivityAt = finiteNumber(status.lastActivityAt);
  const structuredOutput = structuredOutputText(
    status.structuredOutput ?? current?.structuredOutput,
  );

  return {
    runId,
    ...(label ? { label } : {}),
    ...(mode ? { mode } : {}),
    state: attention ? 'attention' : mapState(status.state),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(lastUpdate !== undefined ? { lastUpdate } : {}),
    ...(endedAt !== undefined ? { endedAt } : {}),
    ...(runDuration !== undefined ? { durationMs: runDuration } : {}),
    ...(turnCount !== undefined ? { turnCount } : {}),
    ...(tokens !== undefined ? { tokens } : {}),
    ...(runCost ? { costUsd: runCost.costUsd } : {}),
    ...(currentStep !== undefined ? { currentStep } : {}),
    ...(currentTool ? { currentTool } : {}),
    ...(lastActivityAt !== undefined ? { lastActivityAt } : {}),
    ...(runNote ? { note: runNote } : {}),
    ...(structuredOutput ? { structuredOutput } : {}),
    steps,
    observed: 'reported',
  };
}

/**
 * Live per-step prompt sources in the same order and state vocabulary as `projectRun`.
 * Terminal and unknown steps are dropped before any child session file is considered, so
 * finished or archived history never triggers extra I/O.
 */
function projectPromptSources(status: JsonRecord): LivePromptStep[] {
  const rawSteps = Array.isArray(status.steps) ? status.steps : [];
  const sources: LivePromptStep[] = [];
  for (const [index, value] of rawSteps.entries()) {
    if (index >= MAX_STEPS) break;
    const source = asRecord(value);
    if (!source) continue;
    const watchdog = watchdogOf(source);
    if (!LIVE_DETACHED_STATES.has(stateWithAttention(mapState(source.status), source, watchdog))) {
      continue;
    }
    const runId = rawString(source.runId);
    const description = promptText(source.description);
    const sessionFile = rawString(source.sessionFile);
    const boundedSessionFile =
      sessionFile && sessionFile.length <= MAX_PROMPT_PATH_CHARS ? sessionFile : undefined;
    if (!description && !boundedSessionFile) continue;
    sources.push({
      ...(runId && isSafeRunId(runId) ? { runId } : {}),
      ...(description ? { description } : {}),
      ...(boundedSessionFile ? { sessionFile: boundedSessionFile } : {}),
    });
  }
  return sources;
}

function isSafeRunId(runId: string): boolean {
  return RUN_ID_PATTERN.test(runId) && runId !== TOOL_CALLS_DIR;
}

function uniqueRunIds(runIds: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const raw of runIds) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (!isSafeRunId(id) || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  return unique;
}

/** Transcript ids are chronological; keep the newest runs when a session exceeds the bound. */
function newestRunIds(runIds: readonly string[], limit: number): string[] {
  const unique = uniqueRunIds(runIds);
  return unique.length > limit ? unique.slice(unique.length - limit) : unique;
}

function selectRunIds(runIds: readonly string[]): string[] {
  return newestRunIds(runIds, MAX_RUNS);
}

/** Parent session keys are canonical paths when the artifact records a path, else a bare id. */
function parentSessionKey(value: unknown): string | undefined {
  const sessionId = rawString(value);
  if (!sessionId) return undefined;
  const pathLike = isAbsolute(sessionId) || sessionId.includes('/') || sessionId.includes('\\');
  return pathLike ? resolve(sessionId) : sessionId;
}

/**
 * Bounded, cache-by-stat reader for detached pi-subagents run artifacts.
 *
 * The root is the `async-subagent-runs` directory (see `config.ts`). Run ids must be
 * path-safe tokens; `status.json` is opened only after `realpath` proves it stays
 * inside the canonical root, so a symlinked run directory cannot escape. Any missing,
 * unreadable, oversized, or malformed artifact degrades to `observed: 'unavailable'`.
 */
export class SubagentRunStore {
  private readonly cache = new Map<string, CachedRun>();
  private readonly promptCache = new Map<string, CachedPrompt>();

  constructor(
    readonly root?: string,
    readonly sessionsRoot?: string,
  ) {}

  private async roots(): Promise<{ rootPath: string; realRoot: string } | undefined> {
    if (!this.root) return undefined;
    const rootPath = resolve(this.root);
    try {
      return { rootPath, realRoot: await realpath(rootPath) };
    } catch {
      return undefined;
    }
  }

  private async locateStatus(
    runId: string,
    rootPath: string,
    realRoot: string,
  ): Promise<LocatedStatus | undefined> {
    if (!RUN_ID_PATTERN.test(runId) || runId === TOOL_CALLS_DIR) return undefined;
    const candidate = resolve(rootPath, runId, 'status.json');
    const lexical = relative(rootPath, candidate);
    if (!lexical || lexical.startsWith('..') || isAbsolute(lexical)) return undefined;
    try {
      const canonical = await realpath(candidate);
      const enclosed = relative(realRoot, canonical);
      if (!enclosed || enclosed.startsWith('..') || isAbsolute(enclosed)) return undefined;
      const info = await stat(canonical);
      if (!info.isFile()) return undefined;
      return { path: canonical, mtimeMs: info.mtimeMs, size: info.size };
    } catch {
      return undefined;
    }
  }

  private cacheEntry(runId: string, entry: CachedRun): CachedRun {
    // Refresh insertion order so frequently polled runs survive eviction.
    this.cache.delete(runId);
    this.cache.set(runId, entry);
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    return entry;
  }

  private async loadRun(
    runId: string,
    roots: { rootPath: string; realRoot: string } | undefined,
  ): Promise<{
    run: SubagentRunActivity;
    sessionId?: string;
    parentRunId?: string;
    promptSources?: LivePromptStep[];
    costSummary?: SubagentCostTotals;
  }> {
    if (!roots || !RUN_ID_PATTERN.test(runId) || runId === TOOL_CALLS_DIR) {
      return { run: unavailableRun(runId) };
    }
    const located = await this.locateStatus(runId, roots.rootPath, roots.realRoot);
    if (!located || located.size > MAX_STATUS_BYTES) return { run: unavailableRun(runId) };
    const signature = `${located.path}:${located.mtimeMs}:${located.size}`;
    const cached = this.cache.get(runId);
    if (cached?.signature === signature) return this.cacheEntry(runId, cached);

    try {
      const bytes = await readFile(located.path);
      if (bytes.byteLength > MAX_STATUS_BYTES) return { run: unavailableRun(runId) };
      const status = asRecord(JSON.parse(bytes.toString('utf8')));
      if (!status) return { run: unavailableRun(runId) };
      const run = projectRun(runId, status);
      const sessionId = rawString(status.sessionId);
      const parentRunId = rawString(status.parentWorkflowRunId);
      const safeParentRunId = parentRunId && isSafeRunId(parentRunId) ? parentRunId : undefined;
      const promptSources = projectPromptSources(status);
      const costSummary = runCostSummary(status);
      const entry = this.cacheEntry(runId, {
        signature,
        run,
        ...(sessionId ? { sessionId } : {}),
        ...(safeParentRunId ? { parentRunId: safeParentRunId } : {}),
        ...(promptSources.length > 0 ? { promptSources } : {}),
        ...(costSummary ? { costSummary } : {}),
      });
      return {
        run,
        ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
        ...(entry.parentRunId ? { parentRunId: entry.parentRunId } : {}),
        ...(entry.promptSources ? { promptSources: entry.promptSources } : {}),
        ...(entry.costSummary ? { costSummary: entry.costSummary } : {}),
      };
    } catch {
      return { run: unavailableRun(runId) };
    }
  }

  /** Run ids with a live active-run marker, bounded to safe index entry names. */
  async activeRunIds(): Promise<string[]> {
    const roots = await this.roots();
    if (!roots) return [];
    const indexDir = resolve(roots.realRoot, ACTIVE_RUNS_DIR);
    try {
      const canonicalIndex = await realpath(indexDir);
      const enclosed = relative(roots.realRoot, canonicalIndex);
      if (!enclosed || enclosed.startsWith('..') || isAbsolute(enclosed)) return [];
      const entries = await readdir(canonicalIndex, { withFileTypes: true });
      return entries
        .filter(
          (entry) =>
            entry.isFile() && entry.name !== TOOL_CALLS_DIR && RUN_ID_PATTERN.test(entry.name),
        )
        .map((entry) => entry.name)
        .sort();
    } catch {
      return [];
    }
  }

  /**
   * Active detached runs counted by owning parent session path or bare session id.
   *
   * pi-subagents writes an active marker for a workflow parent run and for every child run
   * it launches (children carry `parentWorkflowRunId`). Only live leaves are counted: a
   * marker must reconcile with a live projected state, and a live run that another live run
   * names as its parent workflow is folded into that parent's family instead of counted
   * beside it. A marker whose artifact is unavailable is never counted because liveness is
   * unprovable.
   */
  async activeCounts(): Promise<Map<string, number>> {
    const roots = await this.roots();
    const counts = new Map<string, number>();
    if (!roots) return counts;
    const ids = await this.activeRunIds();
    const loaded = await Promise.all(
      ids.map(async (id) => ({ id, ...(await this.loadRun(id, roots)) })),
    );
    const live = loaded.filter(
      ({ run }) => run.observed === 'reported' && LIVE_DETACHED_STATES.has(run.state),
    );
    const liveParentIds = new Set<string>();
    for (const { id, parentRunId } of live) {
      if (parentRunId && parentRunId !== id) liveParentIds.add(parentRunId);
    }
    for (const { id, sessionId } of live) {
      // A parent workflow row and its child rows describe one piece of user-visible work;
      // only the leaf rows are counted, so N concurrent children report N.
      if (liveParentIds.has(id)) continue;
      const key = parentSessionKey(sessionId);
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }

  /**
   * Canonical parent session file proven inside the configured sessions root. Every
   * session-scoped artifact read starts from this validation.
   */
  private async canonicalSession(
    sessionPath: string,
  ): Promise<{ realSessions: string; realSession: string } | undefined> {
    if (!this.sessionsRoot) return undefined;
    try {
      const realSessions = await realpath(resolve(this.sessionsRoot));
      const realSession = await realpath(resolve(sessionPath));
      const sessionRel = relative(realSessions, realSession);
      if (!sessionRel || sessionRel.startsWith('..') || isAbsolute(sessionRel)) return undefined;
      const sessionInfo = await stat(realSession);
      if (!sessionInfo.isFile()) return undefined;
      return { realSessions, realSession };
    } catch {
      return undefined;
    }
  }

  /**
   * Resolve a session-owned directory beside the canonical session file and prove it stays
   * inside the configured sessions root.
   */
  private async sessionDirectory(
    sessionPath: string,
    directoryName: string,
  ): Promise<{ dir: string; realDir: string } | undefined> {
    const session = await this.canonicalSession(sessionPath);
    if (!session) return undefined;
    try {
      const dir = await realpath(resolve(dirname(session.realSession), directoryName));
      const dirRel = relative(session.realSessions, dir);
      if (!dirRel || dirRel.startsWith('..') || isAbsolute(dirRel)) return undefined;
      const dirInfo = await stat(dir);
      if (!dirInfo.isDirectory()) return undefined;
      return { dir, realDir: dir };
    } catch {
      return undefined;
    }
  }

  /**
   * Resolve the session's sibling `subagent-artifacts` directory without trusting transcript
   * paths: the session file must canonicalize inside the configured sessions root, and the
   * artifacts directory must itself stay inside that root.
   */
  private artifactRoot(sessionPath: string): Promise<{ dir: string; realDir: string } | undefined> {
    return this.sessionDirectory(sessionPath, 'subagent-artifacts');
  }

  /**
   * Resolve the session-owned `<session-basename>/` directory derived from the validated
   * parent session path, the same directory `PiSessionStore.remove()` deletes.
   */
  private async sessionOwnedDirectory(
    sessionPath: string,
  ): Promise<{ dir: string; realDir: string } | undefined> {
    const session = await this.canonicalSession(sessionPath);
    if (!session || !session.realSession.endsWith('.jsonl')) return undefined;
    const directoryName = basename(session.realSession, '.jsonl');
    if (!directoryName) return undefined;
    return this.sessionDirectory(session.realSession, directoryName);
  }

  /**
   * Read completed workers' `_output.md` artifact contents for the given run ids. Files are
   * matched by the safe run id prefix inside the canonical session artifacts directory, so a
   * transcript path is never opened. Missing or escaping files are simply omitted.
   */
  async artifacts(
    runIds: readonly string[],
    sessionPath?: string,
  ): Promise<Record<string, SubagentOutputArtifact>> {
    if (!sessionPath) return {};
    const ids = uniqueRunIds(runIds).slice(0, MAX_ARTIFACT_FILES);
    if (ids.length === 0) return {};
    const root = await this.artifactRoot(sessionPath);
    if (!root) return {};
    let names: string[];
    try {
      const entries = await readdir(root.dir, { withFileTypes: true });
      names = entries
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort();
    } catch {
      return {};
    }
    const artifacts: Record<string, SubagentOutputArtifact> = {};
    let remaining = MAX_ARTIFACT_TOTAL_BYTES;
    for (const runId of ids) {
      if (remaining <= 0) break;
      const name = names.find(
        (entry) => entry.startsWith(`${runId}_`) && entry.endsWith('_output.md'),
      );
      if (!name) continue;
      const candidate = resolve(root.dir, name);
      const lexical = relative(root.dir, candidate);
      if (!lexical || lexical.startsWith('..') || isAbsolute(lexical)) continue;
      try {
        const canonical = await realpath(candidate);
        const enclosed = relative(root.realDir, canonical);
        if (!enclosed || enclosed.startsWith('..') || isAbsolute(enclosed)) continue;
        const info = await stat(canonical);
        if (!info.isFile()) continue;
        const limit = Math.min(MAX_ARTIFACT_BYTES, remaining);
        const length = Math.min(info.size, limit);
        const handle = await open(canonical, 'r');
        try {
          const buffer = Buffer.alloc(length);
          if (length > 0) await handle.read(buffer, 0, length, 0);
          artifacts[runId] = {
            text: buffer.toString('utf8'),
            truncated: info.size > length,
            bytes: info.size,
          };
          remaining -= length;
        } finally {
          await handle.close();
        }
      } catch {
        continue;
      }
    }
    return artifacts;
  }

  /**
   * Final `structuredOutput` text keyed by run id for any run whose own status artifact
   * carries one. Workflow parent steps do not embed child structured outputs, so the caller
   * passes each step's child run id and reads the child's own `status.json` (cached).
   */
  async structuredOutputs(runIds: readonly string[]): Promise<Record<string, string>> {
    const ids = uniqueRunIds(runIds).slice(0, MAX_STRUCTURED_FILES);
    if (ids.length === 0) return {};
    const roots = await this.roots();
    if (!roots) return {};
    const outputs: Record<string, string> = {};
    await Promise.all(
      ids.map(async (runId) => {
        const { run } = await this.loadRun(runId, roots);
        const value =
          run.structuredOutput ?? run.steps.find((step) => step.structuredOutput)?.structuredOutput;
        if (value) outputs[runId] = value;
      }),
    );
    return outputs;
  }

  private promptCacheEntry(key: string, entry: CachedPrompt): CachedPrompt {
    // Refresh insertion order so frequently polled child sessions survive eviction.
    this.promptCache.delete(key);
    this.promptCache.set(key, entry);
    while (this.promptCache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.promptCache.keys().next().value;
      if (oldest === undefined) break;
      this.promptCache.delete(oldest);
    }
    return entry;
  }

  /**
   * Extract a live child's delegated prompt from the first `role: 'user'` message in its own
   * session JSONL. This is the single documented exception to the path-bearing-field rule:
   * the path is read only for this bounded extraction, never returned or logged, and nothing
   * else from the child transcript leaves the server. Containment is proven by `realpath`,
   * not a lexical prefix, so a session file recorded through a symlinked sessions-root
   * alias still resolves inside the canonical owned directory.
   */
  private async childSessionPrompt(
    sessionFile: string,
    owned: { dir: string; realDir: string },
  ): Promise<string | undefined> {
    if (!isAbsolute(sessionFile)) return undefined;
    const candidate = resolve(sessionFile);
    let canonical: string;
    let info: { mtimeMs: number; size: number };
    try {
      canonical = await realpath(candidate);
      const enclosed = relative(owned.realDir, canonical);
      if (!enclosed || enclosed.startsWith('..') || isAbsolute(enclosed)) return undefined;
      const stats = await stat(canonical);
      if (!stats.isFile()) return undefined;
      info = stats;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        const cached = this.promptCache.get(candidate);
        if (cached?.signature === 'missing') {
          this.promptCacheEntry(candidate, cached);
          return undefined;
        }
        this.promptCacheEntry(candidate, { signature: 'missing' });
      }
      return undefined;
    }
    const signature = `${canonical}:${info.mtimeMs}:${info.size}`;
    const cached = this.promptCache.get(candidate);
    if (cached?.signature === signature) return this.promptCacheEntry(candidate, cached).prompt;
    const prompt = await this.readFirstUserPrompt(canonical, info.size);
    return this.promptCacheEntry(candidate, {
      signature,
      ...(prompt ? { prompt } : {}),
    }).prompt;
  }

  /** Read only the first 64 KiB of a child session JSONL and extract its first user prompt. */
  private async readFirstUserPrompt(path: string, size: number): Promise<string | undefined> {
    const length = Math.min(size, MAX_PROMPT_FILE_BYTES);
    if (length <= 0) return undefined;
    let content: string;
    try {
      const handle = await open(path, 'r');
      try {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await handle.read(buffer, 0, length, 0);
        content = buffer.subarray(0, bytesRead).toString('utf8');
      } finally {
        await handle.close();
      }
    } catch {
      return undefined;
    }
    for (const line of content.split('\n')) {
      if (!line.trim()) continue;
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      const record = asRecord(entry);
      if (!record || record.type !== 'message') continue;
      const message = asRecord(record.message);
      if (!message || message.role !== 'user') continue;
      const blocks = Array.isArray(message.content) ? message.content : [];
      const texts: string[] = [];
      for (const block of blocks) {
        const part = asRecord(block);
        if (part?.type === 'text' && typeof part.text === 'string') texts.push(part.text);
      }
      return boundedPrompt(texts.join('\n'));
    }
    return undefined;
  }

  /**
   * Bounded delegated prompts for live steps, keyed by the step's child run id (falling back
   * to the owning run id). A real `steps[].description` wins without any file read; the
   * `[prompt redacted]` placeholder falls through to the live child's own session file.
   * Terminal and unknown steps are skipped before any file access, and paths never leave
   * the server.
   *
   * Prompts are live-only data, so every bound favors the newest references: only the newest
   * MAX_PROMPT_FILES run ids are loaded, at most MAX_PROMPT_FILES distinct child session
   * files are read (newest run and step first), and the returned prompts total at most
   * MAX_PROMPT_TOTAL_CHARS. Older references are dropped instead of displacing live work.
   */
  async prompts(runIds: readonly string[], sessionPath?: string): Promise<Record<string, string>> {
    if (!sessionPath) return {};
    const ids = newestRunIds(runIds, MAX_PROMPT_FILES);
    if (ids.length === 0) return {};
    const roots = await this.roots();
    if (!roots) return {};
    const loaded = await Promise.all(
      ids.map(async (runId) => ({ runId, ...(await this.loadRun(runId, roots)) })),
    );
    const entries: { key: string; description?: string; sessionFile?: string }[] = [];
    // Transcript ids and steps are chronological; walk them newest-first.
    for (const { runId, promptSources } of [...loaded].reverse()) {
      for (const source of [...(promptSources ?? [])].reverse()) {
        const key = source.runId ?? runId;
        if (source.description) {
          entries.push({ key, description: source.description });
          continue;
        }
        if (source.sessionFile) entries.push({ key, sessionFile: source.sessionFile });
      }
    }
    const files: string[] = [];
    const seenFiles = new Set<string>();
    for (const entry of entries) {
      if (!entry.sessionFile || seenFiles.has(entry.sessionFile)) continue;
      if (files.length >= MAX_PROMPT_FILES) break;
      seenFiles.add(entry.sessionFile);
      files.push(entry.sessionFile);
    }
    const extracted = new Map<string, string>();
    if (files.length > 0) {
      const owned = await this.sessionOwnedDirectory(sessionPath);
      if (owned) {
        const promptsByFile = await Promise.all(
          files.map(async (file) => this.childSessionPrompt(file, owned)),
        );
        files.forEach((file, index) => {
          const prompt = promptsByFile[index];
          if (prompt) extracted.set(file, prompt);
        });
      }
    }
    const prompts: Record<string, string> = {};
    let remainingChars = MAX_PROMPT_TOTAL_CHARS;
    for (const entry of entries) {
      if (remainingChars <= 0) break;
      if (prompts[entry.key]) continue;
      const prompt =
        entry.description ?? (entry.sessionFile ? extracted.get(entry.sessionFile) : undefined);
      if (!prompt) continue;
      const bounded = prompt.slice(0, remainingChars);
      if (!bounded) continue;
      prompts[entry.key] = bounded;
      remainingChars -= bounded.length;
    }
    return prompts;
  }

  /** Run-state projection for the ids referenced by one session's transcript. */
  async activity(runIds: readonly string[]): Promise<SubagentActivity> {
    const selected = selectRunIds(runIds);
    if (selected.length === 0) return { runs: [] };
    const roots = await this.roots();
    const runs = await Promise.all(
      selected.map(async (runId) => (await this.loadRun(runId, roots)).run),
    );
    return { runs };
  }

  /**
   * Per-run cost aggregates for every referenced run with a readable status artifact.
   * Unlike the display-capped `activity()` projection, cost totals must not silently
   * drop older runs, so every unique safe id is loaded through the same stat-signature
   * cache (the `fingerprint()` precedent); only runs pi-subagents recorded usage for
   * contribute a summary.
   */
  async runCosts(runIds: readonly string[]): Promise<SubagentRunCost[]> {
    const ids = uniqueRunIds(runIds);
    if (ids.length === 0) return [];
    const roots = await this.roots();
    if (!roots) return [];
    const loaded = await Promise.all(
      ids.map(async (runId) => ({ runId, ...(await this.loadRun(runId, roots)) })),
    );
    return loaded.flatMap(({ runId, run, costSummary, parentRunId }) =>
      run.observed === 'reported' && costSummary
        ? [
            {
              runId,
              ...costSummary,
              ...(parentRunId ? { parentWorkflowRunId: parentRunId } : {}),
            },
          ]
        : [],
    );
  }

  /**
   * Stable per-session signature for SSE change detection. Sorted so transcript ordering
   * never causes a spurious revision change; `mtimeMs:size` changes whenever Pi updates a
   * run's `status.json`.
   *
   * Every active run is included: omitting runs (as `activity()` does at its display cap)
   * would freeze the revision while an excluded run is the only one advancing, stalling
   * SSE refreshes and background-finish notifications.
   */
  async fingerprint(runIds: readonly string[]): Promise<string> {
    const selected = uniqueRunIds(runIds);
    if (selected.length === 0) return '';
    const roots = await this.roots();
    if (!roots) return '';
    const entries = (
      await Promise.all(
        selected.map(async (runId) => {
          const located = await this.locateStatus(runId, roots.rootPath, roots.realRoot);
          return located ? `${runId}:${located.mtimeMs}:${located.size}` : undefined;
        }),
      )
    ).filter((entry): entry is string => entry !== undefined);
    return entries.sort().join('|');
  }
}

/**
 * Run ids a transcript references: async launch acknowledgements and the run metadata
 * in completion notices. `details.asyncDir` is deliberately ignored; the reader derives
 * the artifact directory from configuration instead of trusting transcript paths.
 */
export function transcriptRunIds(items: readonly TranscriptItem[]): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const add = (value: unknown): void => {
    const id = clip(value);
    if (!id || !isSafeRunId(id) || seen.has(id)) return;
    seen.add(id);
    ids.push(id);
  };

  for (const item of items) {
    if (item.type === 'tool') {
      if (item.name.toLowerCase() !== 'subagent') continue;
      const details = asRecord(item.details);
      if (!details) continue;
      add(clip(details.asyncId) ?? clip(details.runId));
      continue;
    }
    if (item.type !== 'message' || item.role !== 'custom') continue;
    if (item.customType !== 'subagent-notify') continue;
    const details = asRecord(item.details);
    if (!details) continue;
    const runs = Array.isArray(details.runs) ? details.runs : [];
    for (const value of runs) {
      const run = asRecord(value);
      if (!run) continue;
      add(clip(run.runId) ?? clip(run.workflowRunId));
    }
    const workflowChildren = asRecord(details.workflowChildren);
    const children = Array.isArray(workflowChildren?.children) ? workflowChildren.children : [];
    for (const value of children) {
      const child = asRecord(value);
      if (child) add(child.runId);
    }
  }
  return ids;
}

/**
 * Every safe run id referenced by subagent tool/notify details, including nested child run
 * records. Used only to attach bounded output artifact contents; activity projection keeps
 * its own capped id selection.
 */
export function transcriptArtifactRunIds(items: readonly TranscriptItem[]): string[] {
  const ids = new Set<string>(transcriptRunIds(items));
  const visit = (value: unknown, depth: number): void => {
    if (depth > 6) return;
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1);
      return;
    }
    const record = asRecord(value);
    if (!record) return;
    for (const [key, entry] of Object.entries(record)) {
      if (key === 'runId' || key === 'asyncId' || key === 'workflowRunId') {
        const id = clip(entry);
        if (id && isSafeRunId(id)) ids.add(id);
        continue;
      }
      if (entry && typeof entry === 'object') visit(entry, depth + 1);
    }
  };

  for (const item of items) {
    if (item.type === 'tool') {
      if (item.name.toLowerCase() !== 'subagent') continue;
      visit(item.details, 0);
      continue;
    }
    if (item.type !== 'message' || item.role !== 'custom') continue;
    if (
      item.customType !== 'subagent-notify' &&
      item.customType !== 'subagent-incremental-child-notify'
    ) {
      continue;
    }
    visit(item.details, 0);
  }
  return [...ids];
}

/**
 * Sums the run costs that parent-session stats do not already include.
 *
 * Parent stats already count a run's usage when pi-subagents reported it on a tool
 * result in the parent transcript: foreground `subagent` results carry aggregated
 * child usage, and `bg_wait` completions carry the collected async results. Those
 * run ids arrive in `alreadyCountedRunIds` and are skipped. A workflow parent's
 * status-level `totalCost` is the sum of its child runs' totals (pi-subagents writes
 * it that way), so a parent named by any summarized child is skipped in favour of
 * the children; a parent with no summarized children still contributes its own
 * total rather than vanishing. Nested runs are separate run ids whose parent cost
 * aggregates only the parent session's own assistant usage, so they add on top.
 */
export function uncountedAsyncCost(
  summaries: readonly SubagentRunCost[],
  alreadyCountedRunIds: ReadonlySet<string>,
): SubagentCostTotals {
  const totals: SubagentCostTotals = { inputTokens: 0, outputTokens: 0, costUsd: 0 };
  const workflowParentIds = new Set<string>();
  for (const summary of summaries) {
    if (summary.parentWorkflowRunId) workflowParentIds.add(summary.parentWorkflowRunId);
  }
  for (const summary of summaries) {
    if (alreadyCountedRunIds.has(summary.runId)) continue;
    if (workflowParentIds.has(summary.runId)) continue;
    totals.inputTokens += summary.inputTokens;
    totals.outputTokens += summary.outputTokens;
    totals.costUsd += summary.costUsd;
  }
  return totals;
}

/**
 * Run ids whose usage the parent transcript already reported on a tool result, and
 * which `projectTranscript` therefore already summed into session stats: every run
 * named inside a foreground `subagent` result, and every run named inside any tool
 * result's `completions` (the `bg_wait` collection path). Async runs that only
 * launched, completed via `subagent-notify`, or are still running are absent here,
 * so their status-recorded cost is the uncounted remainder.
 */
export function transcriptCountedRunIds(items: readonly TranscriptItem[]): string[] {
  const ids = new Set<string>();
  const visit = (value: unknown, depth: number): void => {
    if (depth > 6) return;
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1);
      return;
    }
    const record = asRecord(value);
    if (!record) return;
    for (const [key, entry] of Object.entries(record)) {
      if (key === 'runId' || key === 'asyncId' || key === 'workflowRunId') {
        const id = clip(entry);
        if (id && isSafeRunId(id)) ids.add(id);
        continue;
      }
      if (entry && typeof entry === 'object') visit(entry, depth + 1);
    }
  };

  for (const item of items) {
    if (item.type !== 'tool') continue;
    const details = asRecord(item.details);
    if (!details) continue;
    if (Array.isArray(details.completions)) visit(details.completions, 0);
    if (item.name.toLowerCase() === 'subagent') visit(details.results, 0);
  }
  return [...ids];
}
