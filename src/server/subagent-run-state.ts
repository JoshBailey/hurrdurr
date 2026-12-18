import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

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
}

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
  const structuredOutput = structuredOutputText(source.structuredOutput);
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
    state: stateWithAttention(mapState(source.status), source, watchdog),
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
    ...(note ? { note } : {}),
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
    ...(currentStep !== undefined ? { currentStep } : {}),
    ...(currentTool ? { currentTool } : {}),
    ...(lastActivityAt !== undefined ? { lastActivityAt } : {}),
    ...(runNote ? { note: runNote } : {}),
    ...(structuredOutput ? { structuredOutput } : {}),
    steps,
    observed: 'reported',
  };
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

function selectRunIds(runIds: readonly string[]): string[] {
  const unique = uniqueRunIds(runIds);
  // Transcript ids are chronological; keep the newest runs when a session exceeds the bound.
  return unique.length > MAX_RUNS ? unique.slice(unique.length - MAX_RUNS) : unique;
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
  ): Promise<{ run: SubagentRunActivity; sessionId?: string }> {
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
      const entry = this.cacheEntry(runId, { signature, run, ...(sessionId ? { sessionId } : {}) });
      return { run, ...(entry.sessionId ? { sessionId: entry.sessionId } : {}) };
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

  /** Active detached runs counted by owning parent session path or bare session id. */
  async activeCounts(): Promise<Map<string, number>> {
    const roots = await this.roots();
    const counts = new Map<string, number>();
    if (!roots) return counts;
    const ids = await this.activeRunIds();
    const loaded = await Promise.all(ids.map((id) => this.loadRun(id, roots)));
    for (const { sessionId } of loaded) {
      const key = parentSessionKey(sessionId);
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }

  /**
   * Resolve the session's sibling `subagent-artifacts` directory without trusting transcript
   * paths: the session file must canonicalize inside the configured sessions root, and the
   * artifacts directory must itself stay inside that root.
   */
  private async artifactRoot(
    sessionPath: string,
  ): Promise<{ dir: string; realDir: string } | undefined> {
    if (!this.sessionsRoot) return undefined;
    try {
      const realSessions = await realpath(resolve(this.sessionsRoot));
      const realSession = await realpath(resolve(sessionPath));
      const sessionRel = relative(realSessions, realSession);
      if (!sessionRel || sessionRel.startsWith('..') || isAbsolute(sessionRel)) return undefined;
      const sessionInfo = await stat(realSession);
      if (!sessionInfo.isFile()) return undefined;
      const dir = await realpath(resolve(dirname(realSession), 'subagent-artifacts'));
      const dirRel = relative(realSessions, dir);
      if (!dirRel || dirRel.startsWith('..') || isAbsolute(dirRel)) return undefined;
      const dirInfo = await stat(dir);
      if (!dirInfo.isDirectory()) return undefined;
      return { dir, realDir: dir };
    } catch {
      return undefined;
    }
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
