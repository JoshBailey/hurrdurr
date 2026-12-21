import { useEffect, useId, useMemo, useRef, useState } from 'react';

import type {
  MessageItem,
  SubagentActivity,
  SubagentActivityState,
  SubagentOutputArtifact,
  SubagentRunActivity,
  SubagentStepActivity,
  ToolItem,
  TranscriptItem,
} from '../shared/types';
import { CopyButton, Markdown } from './Markdown';
import { SubagentStatusIcon, type SubagentStatus } from './SubagentStatusIcon';

/** One child preview/outcome parsed out of a completion notice's `Child outputs:` block. */
interface ChildReport {
  key?: string;
  runId?: string;
  status?: string;
  preview?: string;
  savedPath?: string;
  error?: string;
}

interface SubagentReport {
  summary: string;
  warnings: string[];
  children: ChildReport[];
  paths: { label: string; path: string }[];
  error?: string;
}

interface SessionSubagent {
  key: string;
  label: string;
  agent: string;
  status: SubagentStatus;
  /** Collapsed one-line preview of the delegated task shown on the row. */
  task?: string;
  /** Full delegated prompt, revealed when an in-progress row is expanded. */
  prompt?: string;
  /** Correlation ids, kept for matching notices and child reports. */
  runId?: string;
  workflowKey?: string;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  report?: SubagentReport;
  /** Completed worker output artifact contents, when readable (never a filesystem path). */
  artifact?: SubagentOutputArtifact;
  /** Serialized final structured output from pi-subagents (preferred over the text artifact). */
  structuredOutput?: string;
  /** Authoritative pi-subagents run-state detail, when artifacts were readable. */
  currentTool?: string;
  lastActivityAt?: number;
  lastUpdate?: number;
  note?: string;
  /** The step the run currently points at, when it is part of a multi-step run. */
  active?: boolean;
  currentStep?: number;
  stepIndex?: number;
  stepTotal?: number;
  runState?: SubagentActivityState;
  unconfirmed?: boolean;
}

interface SubagentRun extends SessionSubagent {
  children: SessionSubagent[];
}

const PROGRESS_MESSAGE_TYPES = new Set(['subagent-notify', 'subagent-incremental-child-notify']);
const TERMINAL_STATUSES = new Set<SubagentStatus>([
  'completed',
  'failed',
  'paused',
  'partial',
  'stopped',
]);
const LIVE_STATUSES = new Set<SubagentStatus>(['queued', 'running', 'attention']);

function isLiveStatus(status: SubagentStatus): boolean {
  return LIVE_STATUSES.has(status);
}

/**
 * Boilerplate that Pi-subagents appends to a completion notice. It is correlation metadata for
 * the parent agent, not part of the delegated result, so the panel drops it from what it shows.
 */
const NOTICE_METADATA = [
  /^(?:Background tasks?|Detached foreground tasks?) (?:completed|failed|paused|stopped)\b/,
  /^Workflow receipt: /,
  /^Parallel handoff: /,
  /^Retention-managed async directory: /,
  /^Workflow run: /,
  /^Child runs: /,
  /^Reconciled detached child: /,
  /^Session(?: file| share error)?: /,
  /^Parent action: /,
  /^Scheduled run from /,
  /^(?:Auto-resumed as |Resumed as |Relaunched as |Not auto-resumed: |Resume by hand: |Relaunch it by hand with )/,
];

const CHILD_OUTPUTS_HEADING = 'Child outputs:';
const WATCHDOG_HEADING = 'Watchdog blockers:';
const TASK_SNIPPET_LENGTH = 120;

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function messageText(item: MessageItem): string {
  return item.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n');
}

function toolResultText(tool: ToolItem): string {
  return (
    tool.result?.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n') ?? ''
  );
}

/** A collapsed one-line task reminder; the full prompt stays in the agent's own transcript. */
function taskSnippet(value: unknown): string | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  const collapsed = raw.replace(/\s+/g, ' ');
  return collapsed.length > TASK_SNIPPET_LENGTH
    ? `${collapsed.slice(0, TASK_SNIPPET_LENGTH - 1)}…`
    : collapsed;
}

const TRANSCRIPT_STATUSES: Record<string, SubagentStatus> = {
  queued: 'queued',
  pending: 'queued',
  running: 'running',
  detached: 'running',
  paused: 'paused',
  attention: 'attention',
  needs_attention: 'attention',
  partial: 'partial',
  complete: 'completed',
  completed: 'completed',
  failed: 'failed',
  rejected: 'failed',
  stopped: 'stopped',
  unknown: 'unknown',
};

function subagentStatus(value: unknown): SubagentStatus | undefined {
  return typeof value === 'string' ? TRANSCRIPT_STATUSES[value] : undefined;
}

/** Launch calls and passive lifecycle notices are projected into the pinned panel. */
export function isDedicatedSubagentItem(item: TranscriptItem): boolean {
  if (item.type === 'message') {
    return item.role === 'custom' && PROGRESS_MESSAGE_TYPES.has(item.customType ?? '');
  }
  if (item.type !== 'tool' || item.name.toLowerCase() !== 'subagent' || item.status === 'error') {
    return false;
  }
  const args = item.arguments;
  return (
    typeof args.action !== 'string' &&
    (args.workflow !== undefined ||
      typeof args.agent === 'string' ||
      typeof args.task === 'string' ||
      Array.isArray(args.tasks) ||
      Array.isArray(args.chain))
  );
}

function startedAsyncRun(tool: ToolItem): boolean {
  const details = record(tool.details);
  if (text(details?.asyncId)) return true;
  // Older histories may not have retained tool details. The acknowledgement is stable across
  // single, parallel, and workflow launch variants; actual child output never has this prefix.
  return /^(?:Async(?::| workflow)|Revived\b|Started external-job follow-up\b)/m.test(
    toolResultText(tool),
  );
}

function runId(tool: ToolItem): string | undefined {
  const details = record(tool.details);
  return text(details?.asyncId) ?? text(details?.runId);
}

/**
 * Expands pi-subagents' `{task}` template placeholder in a child task with the call's original
 * request. `{previous}` and `{outputs.<name>}` stay visible because they are only known at
 * runtime, and one pass leaves any placeholder text the request itself contains literal.
 */
function expandTaskTemplate(task: string, originalTask: string | undefined): string {
  if (originalTask === undefined) return task;
  return task.replace(/\{task\}/g, () => originalTask);
}

function launchChild(
  key: string,
  label: string | undefined,
  agent: string | undefined,
  task: string | undefined,
  fallbackLabel: string,
  status: SubagentStatus,
  originalTask: string | undefined,
): SessionSubagent {
  const rawTask = text(task);
  const prompt = rawTask === undefined ? undefined : expandTaskTemplate(rawTask, originalTask);
  const resolvedLabel = text(label) ?? text(agent) ?? fallbackLabel;
  return {
    key,
    workflowKey: key,
    label: resolvedLabel,
    agent: text(agent) ?? 'Subagent',
    status,
    ...(taskSnippet(prompt) ? { task: taskSnippet(prompt) } : {}),
    ...(prompt ? { prompt } : {}),
  };
}

function taskChildren(
  values: readonly unknown[],
  status: SubagentStatus,
  originalTask: string | undefined,
): SessionSubagent[] {
  return values.flatMap((value, index) => {
    const task = record(value);
    if (!task) return [];
    // Pi-subagents names keyless tasks `task-1`, `task-2`, … in its notices; matching that
    // numbering keeps activity steps, workflow children and completions on the same row.
    const key = text(task.key) ?? `task-${index + 1}`;
    return [
      launchChild(
        key,
        text(task.label),
        text(task.agent),
        text(task.task),
        `Subagent ${index + 1}`,
        status,
        originalTask,
      ),
    ];
  });
}

function chainChildren(
  values: readonly unknown[],
  status: SubagentStatus,
  originalTask: string | undefined,
): SessionSubagent[] {
  return values.flatMap((value, index) => {
    const step = record(value);
    if (!step) return [];
    const stepNumber = index + 1;
    const parallel = Array.isArray(step.parallel) ? step.parallel : undefined;
    if (parallel) {
      return parallel.flatMap((itemValue, itemIndex) => {
        const item = record(itemValue);
        if (!item) return [];
        const key = `step-${stepNumber}-${itemIndex + 1}`;
        return [
          launchChild(
            key,
            text(item.label),
            text(item.agent),
            text(item.task),
            `Subagent ${key}`,
            status,
            originalTask,
          ),
        ];
      });
    }
    const key = `step-${stepNumber}`;
    // pi-subagents defaults a task-less chain step to the previous step's output.
    const task = text(step.task) ?? (stepNumber > 1 ? '{previous}' : undefined);
    return [
      launchChild(
        key,
        text(step.label),
        text(step.agent),
        task,
        `Subagent ${stepNumber}`,
        status,
        originalTask,
      ),
    ];
  });
}

/**
 * Projects the child rows a subagent launch call already describes, so each child carries its own
 * delegated prompt. Covers the legacy named `parallel` workflow (`args.args.tasks`), the modern
 * structured `tasks` fan-out and `chain` (sequential steps plus nested `parallel` items). Child
 * keys follow pi-subagents' own `task-<n>`, `step-<n>` and `step-<n>-<m>` conventions so later
 * activity steps and notices merge onto the same row.
 */
function launchChildren(tool: ToolItem, status: SubagentStatus): SessionSubagent[] {
  const args = record(tool.arguments);
  const originalTask = text(args?.task);
  const legacyArgs = record(args?.args);
  if (args?.workflow === 'parallel' && Array.isArray(legacyArgs?.tasks)) {
    return taskChildren(legacyArgs.tasks, status, originalTask);
  }
  if (Array.isArray(args?.tasks)) return taskChildren(args.tasks, status, originalTask);
  if (Array.isArray(args?.chain)) return chainChildren(args.chain, status, originalTask);
  return [];
}

interface WorkflowChild {
  key: string;
  runId?: string;
  workflowKey?: string;
  label: string;
  agent: string;
  status: SubagentStatus;
}

function workflowChildren(details: unknown): WorkflowChild[] {
  const summary = record(record(details)?.workflowChildren);
  const children = Array.isArray(summary?.children) ? summary.children : [];
  return children.flatMap((value, index) => {
    const child = record(value);
    const childId = text(child?.childId);
    if (!child || !childId) return [];
    return [
      {
        key: childId,
        workflowKey: childId,
        ...(text(child.runId) ? { runId: text(child.runId) } : {}),
        label: text(child.sessionName) ?? text(child.agent) ?? childId,
        agent: text(child.agent) ?? 'Subagent',
        status: subagentStatus(child.state) ?? 'running',
      },
    ];
  });
}

function withWorkflowChildren(run: SubagentRun, details: unknown): void {
  for (const child of workflowChildren(details)) {
    const existing = run.children.find(
      (candidate) =>
        candidate.key === child.key ||
        (child.runId && candidate.runId === child.runId) ||
        (candidate.workflowKey && candidate.workflowKey === child.workflowKey),
    );
    if (existing) {
      existing.label = child.label;
      existing.agent = child.agent;
      existing.status = child.status;
      if (child.runId) existing.runId = child.runId;
      if (child.workflowKey) existing.workflowKey = child.workflowKey;
    } else {
      run.children.push({
        key: child.key,
        label: child.label,
        agent: child.agent,
        status: child.status,
        ...(child.runId ? { runId: child.runId } : {}),
        ...(child.workflowKey ? { workflowKey: child.workflowKey } : {}),
      });
    }
  }
}

function settleChildren(run: SubagentRun, status: SubagentStatus): void {
  if (!TERMINAL_STATUSES.has(status)) return;
  for (const child of run.children) {
    if (!TERMINAL_STATUSES.has(child.status)) child.status = status;
  }
}

function updateReportedChildren(run: SubagentRun, notification: Record<string, unknown>): void {
  const reported = [notification.childRuns, notification.childOutputs].flatMap((value) =>
    Array.isArray(value) ? value : [],
  );
  for (const value of reported) {
    const child = record(value);
    const status = subagentStatus(child?.status);
    if (!child || !status) continue;
    const childRunId = text(child.runId);
    const workflowKey = text(child.workflowKey);
    const key = workflowKey ?? childRunId;
    if (!key) continue;
    const agent = text(child.agent);
    const existing = run.children.find(
      (candidate) =>
        (childRunId && candidate.runId === childRunId) ||
        (workflowKey && candidate.workflowKey === workflowKey) ||
        candidate.key === key,
    );
    if (existing) {
      existing.status = status;
      if (agent) existing.agent = agent;
      if (workflowKey) existing.workflowKey = workflowKey;
      if (childRunId) existing.runId = childRunId;
    } else {
      run.children.push({
        key,
        label: agent ?? workflowKey ?? run.label,
        agent: agent ?? 'Subagent',
        status,
        ...(workflowKey ? { workflowKey } : {}),
        ...(childRunId ? { runId: childRunId } : {}),
      });
    }
  }
}

function mergeActivitySteps(run: SubagentRun, steps: readonly SubagentStepActivity[]): void {
  const matched = new Set<SessionSubagent>();
  steps.forEach((step, index) => {
    let existing =
      run.children.find((candidate) => candidate.runId === step.key) ??
      run.children.find((candidate) => candidate.workflowKey === step.key) ??
      run.children.find((candidate) => candidate.key === step.key);
    // pi-subagents leaves parallel/chain step records keyless, so the reader falls back
    // to `step:${index}`. Parallel transcript children are built in launch order, so the
    // same-position child is the same task and must be merged instead of duplicated.
    const synthetic = /^step:(\d+)$/.exec(step.key);
    if (!existing && synthetic) {
      const positional = run.children[Number(synthetic[1])];
      if (positional && !matched.has(positional)) existing = positional;
    }
    if (existing) matched.add(existing);
    const stepIndex = index + 1;
    const stepTotal = steps.length;
    if (existing) {
      existing.status = step.state;
      if (step.runId) existing.runId = step.runId;
      if (step.structuredOutput) existing.structuredOutput = step.structuredOutput;
      existing.stepIndex = stepIndex;
      existing.stepTotal = stepTotal;
      if (step.startedAt !== undefined) existing.startedAt = step.startedAt;
      if (step.endedAt !== undefined) existing.endedAt = step.endedAt;
      if (step.durationMs !== undefined) existing.durationMs = step.durationMs;
      if (step.currentTool !== undefined) existing.currentTool = step.currentTool;
      if (step.note !== undefined) existing.note = step.note;
      if (step.prompt && !existing.prompt) existing.prompt = step.prompt;
      if (step.agent && existing.agent === 'Subagent') existing.agent = step.agent;
      return;
    }
    const fallbackRunId = steps.length === 1 ? run.runId : undefined;
    const childRunId = step.runId ?? fallbackRunId;
    run.children.push({
      key: step.key,
      ...(childRunId ? { runId: childRunId } : {}),
      label: step.label,
      agent: step.agent ?? 'Subagent',
      status: step.state,
      ...(step.startedAt !== undefined ? { startedAt: step.startedAt } : {}),
      ...(step.endedAt !== undefined ? { endedAt: step.endedAt } : {}),
      ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {}),
      ...(step.currentTool !== undefined ? { currentTool: step.currentTool } : {}),
      ...(step.note !== undefined ? { note: step.note } : {}),
      ...(step.prompt ? { prompt: step.prompt } : {}),
      ...(step.structuredOutput ? { structuredOutput: step.structuredOutput } : {}),
      stepIndex,
      stepTotal,
    });
  });
}

function applyRunActivity(run: SubagentRun, activity: SubagentRunActivity): void {
  const transcriptStatus = run.status;
  const unconfirmed = activity.observed === 'unavailable' || activity.state === 'unknown';
  if (unconfirmed) {
    // A terminal transcript outcome (typically a completion notice) is still useful when the
    // machine-local artifacts have been cleaned up; only a still-running row becomes unconfirmed.
    if (TERMINAL_STATUSES.has(transcriptStatus)) return;
    run.status = 'unknown';
    run.runState = 'unknown';
    run.unconfirmed = true;
    for (const child of run.children) {
      if (TERMINAL_STATUSES.has(child.status)) continue;
      child.status = 'unknown';
      child.runState = 'unknown';
      child.unconfirmed = true;
    }
    return;
  }

  if (activity.steps.length > 0) mergeActivitySteps(run, activity.steps);
  if (activity.startedAt !== undefined) run.startedAt = activity.startedAt;
  if (activity.endedAt !== undefined) run.endedAt = activity.endedAt;
  if (activity.durationMs !== undefined) run.durationMs = activity.durationMs;
  run.currentStep = activity.currentStep;
  if (activity.currentTool !== undefined) run.currentTool = activity.currentTool;
  if (activity.lastUpdate !== undefined) run.lastUpdate = activity.lastUpdate;
  if (activity.lastActivityAt !== undefined) run.lastActivityAt = activity.lastActivityAt;
  if (activity.note !== undefined) run.note = activity.note;
  if (activity.structuredOutput) run.structuredOutput = activity.structuredOutput;
  run.runState = activity.state;
  run.status = activity.state;
  if (TERMINAL_STATUSES.has(activity.state)) settleChildren(run, activity.state);

  const currentIndex =
    typeof activity.currentStep === 'number' &&
    activity.currentStep >= 0 &&
    activity.currentStep < activity.steps.length
      ? activity.currentStep
      : activity.steps.findIndex((step) => isLiveStatus(step.state));
  let activeChild: SessionSubagent | undefined;
  if (currentIndex >= 0) {
    activeChild = run.children.find((child) => child.stepIndex === currentIndex + 1);
  }
  activeChild ??= run.children.find((child) => isLiveStatus(child.status));
  if (activeChild) activeChild.active = true;

  const activityAt = activity.lastActivityAt ?? activity.lastUpdate;
  for (const child of run.children) {
    child.runState = activity.state;
    if (activityAt !== undefined && (isLiveStatus(child.status) || child.active)) {
      child.lastActivityAt = activityAt;
    }
  }
  if (activeChild && activity.currentTool && activeChild.currentTool === undefined) {
    activeChild.currentTool = activity.currentTool;
  }
}

function mergeRunActivity(runsById: Map<string, SubagentRun>, activity: SubagentActivity): void {
  for (const activityRun of activity.runs) {
    const run = runsById.get(activityRun.runId);
    if (run) applyRunActivity(run, activityRun);
  }
}

function childField(line: string, prefix: string): string | undefined {
  if (!line.startsWith(prefix)) return undefined;
  const value = line.slice(prefix.length).trim();
  return value && value !== 'unavailable' ? value : undefined;
}

function parseChildReports(lines: readonly string[]): ChildReport[] {
  const reports: ChildReport[] = [];
  let current: ChildReport | undefined;
  let inPreview = false;

  const commit = () => {
    if (!current) return;
    if (current.preview !== undefined) current.preview = current.preview.replace(/\s+$/, '');
    reports.push(current);
    current = undefined;
    inPreview = false;
  };

  for (const raw of lines) {
    const header = /^- key=(\S+) run=(\S+) status=(\S+)$/.exec(raw.trim());
    if (header) {
      commit();
      const key = header[1] === 'unavailable' ? undefined : header[1];
      const run = header[2] === 'unavailable' ? undefined : header[2];
      current = {
        status: header[3],
        ...(key ? { key } : {}),
        ...(run ? { runId: run } : {}),
      };
      continue;
    }
    if (!current) continue;
    if (inPreview) {
      const previewLine = /^\s*\| ?(.*)$/.exec(raw);
      if (previewLine?.[1] !== undefined) {
        current.preview = current.preview
          ? `${current.preview}\n${previewLine[1]}`
          : previewLine[1];
        continue;
      }
      inPreview = false;
    }
    const line = raw.replace(/^ {2}/, '').trimEnd();
    if (/^Preview:$/.test(line)) {
      inPreview = true;
      current.preview ??= '';
      continue;
    }
    const saved = childField(line, 'Saved output: ');
    if (saved) {
      current.savedPath = saved;
      continue;
    }
    const error = childField(line, 'Error: ');
    if (error) current.error = error;
  }

  commit();
  return reports;
}

/**
 * A completion notice carries the delegated result in plain text; `details` deliberately keeps
 * only run metadata. Split the readable result away from the correlation footer.
 */
export function parseCompletionReport(content: string): SubagentReport {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const summary: string[] = [];
  const warnings: string[] = [];
  const childLines: string[] = [];
  let mode: 'summary' | 'children' | 'watchdog' = 'summary';

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === CHILD_OUTPUTS_HEADING) {
      mode = 'children';
      continue;
    }
    if (trimmed === WATCHDOG_HEADING) {
      mode = 'watchdog';
      continue;
    }
    if (mode === 'children') {
      childLines.push(line);
      continue;
    }
    if (mode === 'watchdog') {
      if (trimmed.startsWith('- ')) {
        warnings.push(trimmed.slice(2));
        continue;
      }
      mode = 'summary';
    }
    if (NOTICE_METADATA.some((pattern) => pattern.test(trimmed))) continue;
    if (!trimmed) {
      // Keep paragraph breaks inside the result, never leading or doubled ones.
      if (summary.length && summary.at(-1) !== '') summary.push('');
      continue;
    }
    summary.push(line);
  }

  return {
    summary: summary.join('\n').trim(),
    warnings,
    children: parseChildReports(childLines),
    paths: [],
  };
}

function childMatchesReport(child: SessionSubagent, report: ChildReport): boolean {
  if (report.runId && (child.runId === report.runId || child.key === report.runId)) return true;
  if (report.key && (child.workflowKey === report.key || child.key === report.key)) return true;
  return false;
}

/** A child's own output preview is its result; keep the same shape as a run-level report. */
function reportForChild(child: ChildReport): SubagentReport {
  const paths: { label: string; path: string }[] = [];
  if (child.savedPath) paths.push({ label: 'Saved output', path: child.savedPath });
  return {
    summary: child.preview ?? '',
    warnings: [],
    children: [],
    paths,
    ...(child.error ? { error: child.error } : {}),
  };
}

function projectSubagents(items: TranscriptItem[], activity?: SubagentActivity): SessionSubagent[] {
  const runs = new Map<string, SubagentRun>();
  const runsById = new Map<string, SubagentRun>();

  for (const item of items) {
    if (isDedicatedSubagentItem(item) && item.type === 'tool') {
      const id = runId(item);
      const status =
        item.status === 'running' || startedAsyncRun(item)
          ? 'running'
          : item.status === 'error'
            ? 'failed'
            : 'completed';
      const label =
        text(item.arguments.agent) ??
        (item.arguments.workflow === 'parallel' ? 'Parallel workflow' : 'Workflow');
      const prompt = text(item.arguments.task);
      const run: SubagentRun = {
        key: id ? `run:${id}` : `call:${item.callId}`,
        ...(id ? { runId: id } : {}),
        label,
        agent: text(item.arguments.agent) ?? label,
        status,
        startedAt: item.timestamp,
        ...(taskSnippet(prompt) ? { task: taskSnippet(prompt) } : {}),
        ...(prompt ? { prompt } : {}),
        children: launchChildren(item, status),
      };
      if (status === 'completed' && !startedAsyncRun(item)) {
        const details = record(item.details);
        const results = Array.isArray(details?.results) ? details.results : [];
        const first = record(results[0]);
        const structured = first?.structuredOutput;
        if (structured !== undefined) {
          const serialized =
            typeof structured === 'string' ? structured : JSON.stringify(structured, null, 2);
          if (serialized?.trim()) run.structuredOutput = serialized;
        }
        const rawOutput =
          text(first?.finalOutput) ??
          text(
            toolResultText(item)
              .replace(/^Run fan-out:.*\n?/m, '')
              .trim(),
          );
        if (rawOutput) {
          run.report = { summary: rawOutput, warnings: [], children: [], paths: [] };
        }
      }
      runs.set(run.key, run);
      if (id) runsById.set(id, run);
      withWorkflowChildren(run, item.details);
      settleChildren(run, status);
      continue;
    }

    if (item.type !== 'message' || item.role !== 'custom') continue;
    const content = messageText(item);

    if (item.customType === 'subagent-notify') {
      const details = record(item.details);
      const notifications = Array.isArray(details?.runs) ? details.runs : [];
      const report = parseCompletionReport(content);
      const matched: SubagentRun[] = [];
      for (const value of notifications) {
        const notification = record(value);
        const status = subagentStatus(notification?.status);
        if (!notification || !status) continue;
        const id = text(notification.workflowRunId) ?? text(notification.runId);
        let run = id ? runsById.get(id) : undefined;
        if (!run) {
          const key = id ? `run:${id}` : `notice:${item.id}`;
          run = {
            key,
            ...(id ? { runId: id } : {}),
            label: text(notification.agent) ?? 'Subagent',
            agent: text(notification.agent) ?? 'Subagent',
            status,
            children: [],
          };
          runs.set(key, run);
          if (id) runsById.set(id, run);
        }
        run.status = status;
        run.endedAt = item.timestamp;
        const durationMs = notification.durationMs;
        if (typeof durationMs === 'number' && durationMs > 0) run.durationMs = durationMs;
        updateReportedChildren(run, notification);
        settleChildren(run, status);
        matched.push(run);
      }
      // Grouped notices describe several runs in one body; it stays readable on the first
      // completed terminal row and never hands a live row (paused included) a result it has
      // not produced.
      const target = matched.find(
        (run) => run.status !== 'paused' && TERMINAL_STATUSES.has(run.status),
      );
      if (target) target.report = report;
      continue;
    }

    if (item.customType === 'subagent-incremental-child-notify') {
      const workflowRunId = /^Workflow run:\s*(\S+)\s*$/m.exec(content)?.[1];
      const run = workflowRunId ? runsById.get(workflowRunId) : undefined;
      const details = record(item.details);
      const childKey = text(details?.childKey);
      const status = subagentStatus(details?.outcome);
      if (!run || !childKey || !status) continue;
      const childRunId = /^Child run:\s*(\S+)\s*$/m.exec(content)?.[1];
      updateReportedChildren(run, {
        childRuns: [
          {
            runId: childRunId ?? childKey,
            workflowKey: childKey,
            status: details?.outcome,
          },
        ],
      });
    }
  }

  if (activity) mergeRunActivity(runsById, activity);

  return [...runs.values()].flatMap((run) => {
    const reportedChildren = run.report?.children ?? [];
    if (run.children.length) {
      return run.children.map((child, index) => {
        const reported = reportedChildren.find((candidate) => childMatchesReport(child, candidate));
        // Children inherit the workflow's span; per-child timing is not in the transcript.
        const startedAt = child.startedAt ?? run.startedAt;
        const endedAt = child.endedAt ?? run.endedAt;
        const durationMs =
          child.durationMs ?? (run.children.length === 1 ? run.durationMs : undefined);
        const report =
          reported !== undefined
            ? reportForChild(reported)
            : reportedChildren.length === 0 && index === 0 && hasReadableReport(run.report)
              ? run.report
              : undefined;
        const note =
          child.note ??
          (child.status === 'attention' ||
          child.runState === 'attention' ||
          child.status === 'paused' ||
          child.runState === 'paused' ||
          child.active
            ? run.note
            : undefined);
        const live = isLiveStatus(child.status);
        const currentTool =
          child.currentTool ?? (child.active || live ? run.currentTool : undefined);
        const lastActivityAt =
          child.lastActivityAt ?? (child.active || live ? run.lastActivityAt : undefined);
        const lastUpdate = child.lastUpdate ?? (child.active || live ? run.lastUpdate : undefined);
        // A child never borrows the shared original request as its own task; run-state prompts
        // fill a missing child prompt before falling back to the parent run's prompt.
        const prompt =
          child.prompt ??
          (child.runId ? activity?.prompts?.[child.runId] : undefined) ??
          run.prompt;
        const task = child.task ?? (prompt ? taskSnippet(prompt) : run.task);
        const runState = child.runState ?? run.runState;
        const artifact = child.runId ? activity?.artifacts?.[child.runId] : undefined;
        const structuredOutput =
          child.structuredOutput ??
          (child.runId ? activity?.structuredOutputs?.[child.runId] : undefined);
        return {
          ...child,
          key: `${run.key}:${child.key}`,
          ...(task !== undefined ? { task } : {}),
          ...(prompt !== undefined ? { prompt } : {}),
          ...(startedAt !== undefined ? { startedAt } : {}),
          ...(endedAt !== undefined ? { endedAt } : {}),
          ...(durationMs !== undefined ? { durationMs } : {}),
          ...(currentTool !== undefined ? { currentTool } : {}),
          ...(lastActivityAt !== undefined ? { lastActivityAt } : {}),
          ...(lastUpdate !== undefined ? { lastUpdate } : {}),
          ...(runState !== undefined ? { runState } : {}),
          ...(note !== undefined ? { note } : {}),
          ...(report ? { report } : {}),
          ...(artifact ? { artifact } : {}),
          ...(structuredOutput ? { structuredOutput } : {}),
        };
      });
    }
    const active = isLiveStatus(run.status);
    const runArtifact = run.runId ? activity?.artifacts?.[run.runId] : undefined;
    const runStructuredOutput =
      run.structuredOutput ?? (run.runId ? activity?.structuredOutputs?.[run.runId] : undefined);
    return [
      {
        key: run.key,
        label: run.label,
        agent: run.agent,
        status: run.status,
        ...(run.task ? { task: run.task } : {}),
        ...(run.prompt ? { prompt: run.prompt } : {}),
        ...(run.runId ? { runId: run.runId } : {}),
        ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
        ...(run.endedAt !== undefined ? { endedAt: run.endedAt } : {}),
        ...(run.durationMs !== undefined ? { durationMs: run.durationMs } : {}),
        ...(run.report ? { report: run.report } : {}),
        ...(runArtifact ? { artifact: runArtifact } : {}),
        ...(runStructuredOutput ? { structuredOutput: runStructuredOutput } : {}),
        ...(run.currentTool !== undefined ? { currentTool: run.currentTool } : {}),
        ...(run.lastUpdate !== undefined ? { lastUpdate: run.lastUpdate } : {}),
        ...(run.lastActivityAt !== undefined ? { lastActivityAt: run.lastActivityAt } : {}),
        ...(run.note !== undefined ? { note: run.note } : {}),
        ...(run.runState !== undefined ? { runState: run.runState } : {}),
        ...(active ? { active: true } : {}),
        ...(run.unconfirmed ? { unconfirmed: true } : {}),
        ...(run.stepIndex !== undefined ? { stepIndex: run.stepIndex } : {}),
        ...(run.stepTotal !== undefined ? { stepTotal: run.stepTotal } : {}),
      },
    ];
  });
}

function formatDuration(milliseconds: number): string | undefined {
  if (!Number.isFinite(milliseconds) || milliseconds < 1000) return undefined;
  const seconds = Math.round(milliseconds / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  if (minutes < 60) return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function relativeTime(timestamp: number, now: number): string | undefined {
  const elapsed = now - timestamp;
  if (!Number.isFinite(elapsed)) return undefined;
  const seconds = Math.max(0, Math.floor(elapsed / 1000));
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

interface SubagentMeta {
  kind: 'live' | 'unavailable';
  text: string;
}

function subagentMeta(subagent: SessionSubagent, now: number): SubagentMeta | undefined {
  if (subagent.status === 'unknown' || subagent.unconfirmed) {
    return { kind: 'unavailable', text: 'State unavailable · run artifacts are gone' };
  }
  if (!isLiveStatus(subagent.status)) return undefined;
  const parts: string[] = [];
  if (subagent.currentTool) parts.push(subagent.currentTool);
  const activityAt = subagent.lastActivityAt ?? subagent.lastUpdate;
  if (activityAt !== undefined) {
    const relative = relativeTime(activityAt, now);
    if (relative) parts.push(`active ${relative}`);
  }
  if (subagent.status === 'attention' && subagent.note) parts.push(subagent.note);
  if (!parts.length && subagent.status === 'queued') parts.push('Queued');
  return parts.length ? { kind: 'live', text: parts.join(' · ') } : undefined;
}

/**
 * Wall-clock span of the fleet: from the first launch to the last terminal state, or to now while
 * anything is still running. Exact per-run durations come from the notice when it reports one.
 */
function fleetElapsed(
  subagents: readonly SessionSubagent[],
  now: number,
  running: boolean,
): string | undefined {
  const counted = subagents.filter(
    (subagent) => subagent.status !== 'unknown' && !subagent.unconfirmed,
  );
  const starts = counted.flatMap((subagent) =>
    subagent.startedAt === undefined ? [] : [subagent.startedAt],
  );
  if (!starts.length) {
    // A notice-only run has no observable launch time, but may still report its own duration.
    const durations = counted.flatMap((subagent) =>
      subagent.durationMs === undefined ? [] : [subagent.durationMs],
    );
    return durations.length ? formatDuration(Math.max(...durations)) : undefined;
  }
  const ends = counted.flatMap((subagent) => {
    if (subagent.endedAt !== undefined) return [subagent.endedAt];
    if (subagent.startedAt !== undefined && subagent.durationMs !== undefined) {
      return [subagent.startedAt + subagent.durationMs];
    }
    return [];
  });
  const start = Math.min(...starts);
  const end = running ? now : ends.length ? Math.max(...ends) : undefined;
  if (end === undefined || end <= start) return undefined;
  return formatDuration(end - start);
}

function PathLine({ label, path }: { label: string; path: string }) {
  return (
    <div className="subagent-report-path">
      <span className="subagent-report-path-label">{label}</span>
      <code>{path}</code>
      <CopyButton getText={() => path} label={`Copy ${label.toLowerCase()}`} copiedLabel="Copied" />
    </div>
  );
}

interface FinalResult {
  text: string;
  truncated?: boolean;
  bytes?: number;
}

function SubagentReportView({
  report,
  result,
  cwd,
  id,
}: {
  report: SubagentReport;
  result?: FinalResult;
  cwd?: string;
  id: string;
}) {
  const hasSummary = report.summary.trim().length > 0;
  const resultText = result?.text.trim() ? result : undefined;
  return (
    <div className="subagent-report" id={id}>
      {report.warnings.length > 0 && (
        <ul className="subagent-report-warnings" aria-label="Subagent warnings">
          {report.warnings.map((warning, index) => (
            <li key={index}>{warning}</li>
          ))}
        </ul>
      )}
      {report.error && (
        <p className="subagent-report-error" role="alert">
          {report.error}
        </p>
      )}
      {resultText ? (
        <div className="subagent-artifact">
          <div className="tool-section-label">Final result</div>
          <div className="subagent-report-text" tabIndex={0} aria-label="Subagent final result">
            <Markdown text={resultText.text} cwd={cwd} />
          </div>
          {resultText.truncated && (
            <p className="subagent-report-empty">
              Final result truncated (
              {(resultText.bytes ?? 0) > 0 ? Math.ceil((resultText.bytes ?? 0) / 1024) : 0} KB on
              disk).
            </p>
          )}
        </div>
      ) : (
        hasSummary && (
          <div className="subagent-report-text" tabIndex={0} aria-label="Subagent result">
            <Markdown text={report.summary} cwd={cwd} />
          </div>
        )
      )}
      {report.children.length > 0 && (
        <ul className="subagent-report-children" aria-label="Subagent child outputs">
          {report.children.map((child, index) => (
            <li key={child.runId ?? child.key ?? index}>
              <div className="subagent-report-child-heading">
                <strong>{child.key ?? child.runId ?? `Child ${index + 1}`}</strong>
                {child.status && <span>{child.status}</span>}
              </div>
              {child.error && (
                <p className="subagent-report-error" role="alert">
                  {child.error}
                </p>
              )}
              {child.preview && (
                <div className="subagent-report-text" tabIndex={0} aria-label="Child output">
                  <Markdown text={child.preview} cwd={cwd} />
                </div>
              )}
              {child.savedPath && <PathLine label="Saved output" path={child.savedPath} />}
            </li>
          ))}
        </ul>
      )}
      {report.paths.map((entry) => (
        <PathLine key={entry.label} label={entry.label} path={entry.path} />
      ))}
      {!resultText && !hasSummary && !report.error && report.children.length === 0 && (
        <p className="subagent-report-empty">No result text was recorded for this run.</p>
      )}
    </div>
  );
}

/** Marks a row whose completion notice carried a readable result. */
function ResultMarkIcon() {
  return (
    <span className="subagent-panel-result-icon" aria-hidden="true">
      <svg
        viewBox="0 0 16 16"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M9.5 2H5a1.5 1.5 0 0 0-1.5 1.5v9A1.5 1.5 0 0 0 5 14h6a1.5 1.5 0 0 0 1.5-1.5V5z" />
        <path d="M9.5 2v3H13" />
        <path d="M6 8.5h4M6 11h4" />
      </svg>
    </span>
  );
}

function hasReadableReport(report: SubagentReport | undefined): report is SubagentReport {
  return Boolean(
    report &&
    (report.summary.trim() ||
      report.error ||
      report.warnings.length ||
      report.children.length ||
      report.paths.length),
  );
}

/** In-progress rows (including resumable paused runs) reveal their full delegated prompt. */
function hasExpandablePrompt(subagent: SessionSubagent): boolean {
  return (
    (subagent.status === 'paused' || !TERMINAL_STATUSES.has(subagent.status)) &&
    Boolean(subagent.prompt)
  );
}

/** Only a terminal or unavailable-state row may reveal a final result. */
function showsResult(status: SubagentStatus): boolean {
  return status !== 'paused' && (TERMINAL_STATUSES.has(status) || status === 'unknown');
}

function isExpandableSubagent(subagent: SessionSubagent): boolean {
  return (
    (showsResult(subagent.status) && hasReadableReport(subagent.report)) ||
    Boolean(finalResultFor(subagent)) ||
    hasExpandablePrompt(subagent)
  );
}

/**
 * Formats a serialized structured output for reading. Reviewer-style `{verdict, summary,
 * findings}` results become Markdown; anything else is pretty-printed JSON so no fields
 * are hidden.
 */
function formatStructuredOutput(raw: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw;
  }
  if (typeof parsed === 'string') {
    const inner = parsed;
    try {
      parsed = JSON.parse(inner);
    } catch {
      return inner;
    }
  }
  const value = record(parsed);
  if (
    value &&
    typeof value.verdict === 'string' &&
    typeof value.summary === 'string' &&
    Object.keys(value).every((key) => ['verdict', 'summary', 'findings'].includes(key))
  ) {
    const lines = [`**Verdict:** ${value.verdict}`, '', value.summary.trim()];
    const findings = Array.isArray(value.findings) ? value.findings : [];
    if (findings.length > 0) {
      lines.push('', `**Findings (${findings.length})**`);
      findings.forEach((entry, index) => {
        const finding = record(entry);
        if (!finding) {
          lines.push(`- ${String(entry)}`);
          return;
        }
        const severity = text(finding.severity);
        const title = text(finding.title) ?? `Finding ${index + 1}`;
        const location = text(finding.location);
        lines.push(
          '',
          `- **${severity ? `[${severity}] ` : ''}${title}**${location ? ` — \`${location}\`` : ''}`,
        );
        if (text(finding.evidence)) lines.push(`  - Evidence: ${text(finding.evidence)}`);
        if (text(finding.requiredFix)) lines.push(`  - Required fix: ${text(finding.requiredFix)}`);
      });
    }
    return lines.join('\n');
  }
  return `\`\`\`json\n${JSON.stringify(parsed, null, 2)}\n\`\`\``;
}

/**
 * Final result of a completed worker: its structured output when the agent ended with one,
 * otherwise the retained output artifact text. Intermediate transcript prompts/previews are
 * never preferred over these.
 */
function finalResultFor(subagent: SessionSubagent): FinalResult | undefined {
  if (!showsResult(subagent.status)) return undefined;
  const structured = subagent.structuredOutput?.trim();
  if (structured) return { text: formatStructuredOutput(structured) };
  const artifactText = subagent.artifact?.text.trim();
  if (subagent.artifact && artifactText) {
    return {
      text: subagent.artifact.text,
      truncated: subagent.artifact.truncated,
      bytes: subagent.artifact.bytes,
    };
  }
  return undefined;
}

function SubagentRow({
  subagent,
  cwd,
  expanded,
  now,
  onToggle,
}: {
  subagent: SessionSubagent;
  cwd?: string;
  expanded: boolean;
  now: number;
  onToggle: () => void;
}) {
  const bodyId = useId();
  const showAgent = subagent.label !== subagent.agent;
  const subject = showAgent ? subagent.label : subagent.agent;
  // A task prompt that just repeats the row's own name (common for parallel tasks) is noise.
  const task =
    subagent.task && subagent.task !== subject && subagent.task !== subagent.agent
      ? subagent.task
      : undefined;
  const report = subagent.report;
  const showResult = showsResult(subagent.status);
  const result = finalResultFor(subagent);
  const hasReport = showResult && (hasReadableReport(report) || Boolean(result));
  const prompt = hasExpandablePrompt(subagent) ? subagent.prompt : undefined;
  const expandable = hasReport || Boolean(prompt);
  const disclosureLabel = hasReport ? 'result from' : 'prompt for';
  const meta = subagentMeta(subagent, now);

  const content = (
    <>
      <span className="subagent-panel-subject">
        <span className="subagent-panel-subject-line">
          <span className="task-panel-subject">{subject}</span>
          {showAgent && <span className="subagent-panel-type">{subagent.agent}</span>}
          {task && <span className="subagent-panel-task">{task}</span>}
        </span>
        {(subagent.active || meta) && (
          <span className="subagent-panel-submeta">
            {subagent.active && <span className="subagent-panel-active">Active</span>}
            {meta && <span className={`subagent-panel-meta ${meta.kind}`}>{meta.text}</span>}
          </span>
        )}
      </span>
      {hasReport && <ResultMarkIcon />}
      <SubagentStatusIcon status={subagent.status} />
    </>
  );

  return (
    <li
      className={`task-panel-item subagent-panel-item ${subagent.status}${subagent.active ? ' is-active' : ''}${expanded ? ' is-expanded' : ''}`}
      aria-current={subagent.active ? 'step' : undefined}
    >
      {expandable ? (
        // The whole row is the disclosure target, so a missed tap on a 24px chip is not the only way in.
        <button
          className="subagent-panel-row"
          type="button"
          aria-expanded={expanded}
          aria-controls={bodyId}
          aria-label={`${expanded ? 'Hide' : 'Show'} ${disclosureLabel} ${subject}: ${subagent.status}`}
          onClick={onToggle}
        >
          {content}
        </button>
      ) : (
        <div className="subagent-panel-row">{content}</div>
      )}
      {expanded && expandable && (
        <div className="subagent-panel-detail" id={bodyId}>
          {prompt && (
            <div className="subagent-prompt">
              <div className="tool-section-label">Prompt</div>
              <p className="subagent-prompt-text">{prompt}</p>
            </div>
          )}
          {(report || result) && hasReport && (
            <SubagentReportView
              report={report ?? { summary: '', warnings: [], children: [], paths: [] }}
              result={result}
              cwd={cwd}
              id={`${bodyId}-report`}
            />
          )}
        </div>
      )}
    </li>
  );
}

function chipNotes(subagents: readonly SessionSubagent[]): string {
  return [...new Set(subagents.flatMap((subagent) => (subagent.note ? [subagent.note] : [])))].join(
    ' · ',
  );
}

export function SubagentPanel({
  items,
  cwd,
  activity,
}: {
  items: TranscriptItem[];
  cwd?: string;
  activity?: SubagentActivity;
}) {
  const subagents = useMemo(() => projectSubagents(items, activity), [items, activity]);
  // The panel starts collapsed so the header never steals transcript height until asked.
  const [expanded, setExpanded] = useState(false);
  const [expandedRow, setExpandedRow] = useState<string>();
  const panelRef = useRef<HTMLElement>(null);
  const listId = useId();
  const live = subagents.some(
    (subagent) => isLiveStatus(subagent.status) || isLiveStatus(subagent.runState ?? 'unknown'),
  );
  const [now, setNow] = useState(() => Date.now());
  const stateRevision = subagents
    .map((subagent) => `${subagent.key}:${subagent.status}`)
    .join('\n');

  useEffect(() => {
    // Keep the reader's place while a result is open instead of yanking the list to the bottom.
    if (expandedRow) return;
    const panel = panelRef.current;
    if (panel) panel.scrollTop = panel.scrollHeight;
  }, [stateRevision, expandedRow]);

  useEffect(() => {
    if (!live) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live]);

  // A row that stops existing must not keep the panel in its tall expanded shape.
  useEffect(() => {
    if (
      expandedRow &&
      !subagents.some((subagent) => subagent.key === expandedRow && isExpandableSubagent(subagent))
    ) {
      setExpandedRow(undefined);
    }
  }, [expandedRow, subagents]);

  if (!subagents.length) return null;

  const count = (status: SubagentStatus) =>
    subagents.filter((subagent) => subagent.status === status).length;
  const counts = (
    [
      'running',
      'queued',
      'attention',
      'partial',
      'completed',
      'failed',
      'paused',
      'stopped',
      'unknown',
    ] as const
  )
    .map((status) => {
      const total = count(status);
      return total ? `${total} ${status}` : undefined;
    })
    .filter((part) => part !== undefined)
    .filter(Boolean)
    .join(' · ');
  const runningAgents = [
    ...new Set(subagents.filter((subagent) => subagent.status === 'running').map((s) => s.agent)),
  ];
  const runningNames =
    runningAgents.length > 0 && runningAgents.length <= 2 ? ` (${runningAgents.join(', ')})` : '';
  const activeStep = live
    ? (subagents.find((subagent) => subagent.active && isLiveStatus(subagent.status)) ??
      subagents.find((subagent) => isLiveStatus(subagent.status)))
    : undefined;
  const progress =
    activeStep?.stepIndex !== undefined && activeStep.stepTotal !== undefined
      ? `step ${activeStep.stepIndex} of ${activeStep.stepTotal}`
      : undefined;
  const attentionRows = subagents.filter(
    (subagent) =>
      subagent.status === 'attention' ||
      subagent.runState === 'attention' ||
      subagent.status === 'paused' ||
      subagent.runState === 'paused',
  );
  const needsAttention = attentionRows.some(
    (subagent) => subagent.status === 'attention' || subagent.runState === 'attention',
  );
  const chip = attentionRows.length
    ? {
        label: 'Needs attention',
        tone: needsAttention ? 'attention' : 'paused',
        notes: chipNotes(attentionRows),
      }
    : undefined;
  const elapsed = fleetElapsed(subagents, now, live);

  return (
    <section
      className={`task-panel subagent-panel${expandedRow ? ' is-expanded' : ''}`}
      aria-label="Subagent progress"
      tabIndex={expanded ? 0 : -1}
      ref={panelRef}
    >
      <button
        className="subagent-panel-heading"
        type="button"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="subagent-panel-title">
          <span className="subagent-panel-chevron" aria-hidden="true">
            ▸
          </span>
          <strong>Subagents</strong>
        </span>
        <span className="subagent-panel-summary">
          <span aria-live="polite">{counts}</span>
          {chip && (
            <span
              className={`subagent-panel-chip ${chip.tone}`}
              role="status"
              aria-label={chip.notes ? `${chip.label}: ${chip.notes}` : chip.label}
              title={chip.notes ? `${chip.label}: ${chip.notes}` : chip.label}
            >
              <span className="subagent-panel-chip-label">{chip.label}</span>
              {chip.notes && <span className="subagent-panel-chip-note">{chip.notes}</span>}
            </span>
          )}
          {runningNames && <span className="subagent-panel-running">{runningNames}</span>}
          {activeStep && <span className="subagent-panel-active-step">{activeStep.label}</span>}
          {progress && <span className="subagent-panel-progress">{progress}</span>}
          {elapsed && <span className="subagent-panel-elapsed"> · {elapsed}</span>}
        </span>
      </button>
      <ul
        className="task-panel-list subagent-panel-list"
        id={listId}
        aria-label="Subagent list"
        hidden={!expanded}
      >
        {subagents.map((subagent) => (
          <SubagentRow
            key={subagent.key}
            subagent={subagent}
            cwd={cwd}
            expanded={expandedRow === subagent.key}
            now={now}
            onToggle={() =>
              setExpandedRow((current) => (current === subagent.key ? undefined : subagent.key))
            }
          />
        ))}
      </ul>
    </section>
  );
}
