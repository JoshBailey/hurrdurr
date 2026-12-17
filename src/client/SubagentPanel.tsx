import { useEffect, useId, useMemo, useRef, useState } from 'react';

import type { MessageItem, ToolItem, TranscriptItem } from '../shared/types';
import { CopyButton, Markdown } from './Markdown';
import { SubagentStatusIcon, type SubagentStatus } from './SubagentStatusIcon';

/** One child preview/outcome parsed out of a completion notice's `Child outputs:` block. */
interface ChildReport {
  key?: string;
  runId?: string;
  status?: string;
  preview?: string;
  savedPath?: string;
  artifactPath?: string;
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
}

interface SubagentRun extends SessionSubagent {
  children: SessionSubagent[];
}

const PROGRESS_MESSAGE_TYPES = new Set(['subagent-notify', 'subagent-incremental-child-notify']);
const TERMINAL_STATUSES = new Set<SubagentStatus>(['completed', 'failed', 'paused', 'stopped']);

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

function subagentStatus(value: unknown): SubagentStatus | undefined {
  if (value === 'running' || value === 'detached' || value === 'pending') return 'running';
  if (value === 'completed' || value === 'complete') return 'completed';
  if (value === 'failed' || value === 'rejected') return 'failed';
  if (value === 'paused') return 'paused';
  if (value === 'stopped') return 'stopped';
  return undefined;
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
    (args.workflow !== undefined || typeof args.agent === 'string' || typeof args.task === 'string')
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

function parallelChildren(tool: ToolItem, status: SubagentStatus): SessionSubagent[] {
  if (tool.arguments.workflow !== 'parallel') return [];
  const args = record(tool.arguments.args);
  const tasks = Array.isArray(args?.tasks) ? args.tasks : [];
  return tasks.flatMap((value, index) => {
    const task = record(value);
    if (!task) return [];
    const label = text(task.label) ?? text(task.agent) ?? `Subagent ${index + 1}`;
    // Pi-subagents names keyless parallel tasks `task-1`, `task-2`, … in its notices; matching
    // that numbering keeps per-child completions attached to the row they belong to.
    const key = text(task.key) ?? `task-${index + 1}`;
    const prompt = text(task.task);
    return [
      {
        key,
        workflowKey: key,
        label,
        agent: text(task.agent) ?? 'Subagent',
        status,
        ...(taskSnippet(prompt) ? { task: taskSnippet(prompt) } : {}),
        ...(prompt ? { prompt } : {}),
      },
    ];
  });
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
    const artifact = line.startsWith('Output artifact (retention-managed): ')
      ? line.slice('Output artifact (retention-managed): '.length).trim()
      : undefined;
    if (artifact) {
      current.artifactPath = artifact;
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
  if (report.runId && child.runId === report.runId) return true;
  if (report.key && (child.workflowKey === report.key || child.key === report.key)) return true;
  return false;
}

/** A child's own output preview is its result; keep the same shape as a run-level report. */
function reportForChild(child: ChildReport): SubagentReport {
  const paths: { label: string; path: string }[] = [];
  if (child.savedPath) paths.push({ label: 'Saved output', path: child.savedPath });
  if (child.artifactPath) paths.push({ label: 'Output artifact', path: child.artifactPath });
  return {
    summary: child.preview ?? '',
    warnings: [],
    children: [],
    paths,
    ...(child.error ? { error: child.error } : {}),
  };
}

function projectSubagents(items: TranscriptItem[]): SessionSubagent[] {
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
        children: parallelChildren(item, status),
      };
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
      // Grouped notices describe several runs in one body; it stays readable on the first row.
      const target = matched[0];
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

  return [...runs.values()].flatMap((run) => {
    const reportedChildren = run.report?.children ?? [];
    if (run.children.length) {
      return run.children.map((child) => {
        const reported = reportedChildren.find((candidate) => childMatchesReport(child, candidate));
        // Children inherit the workflow's span; per-child timing is not in the transcript.
        const startedAt = child.startedAt ?? run.startedAt;
        const endedAt = child.endedAt ?? run.endedAt;
        return {
          ...child,
          key: `${run.key}:${child.key}`,
          ...(startedAt !== undefined ? { startedAt } : {}),
          ...(endedAt !== undefined ? { endedAt } : {}),
          ...(reported ? { report: reportForChild(reported) } : {}),
        };
      });
    }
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

/**
 * Wall-clock span of the fleet: from the first launch to the last terminal state, or to now while
 * anything is still running. Exact per-run durations come from the notice when it reports one.
 */
function fleetElapsed(
  subagents: readonly SessionSubagent[],
  now: number,
  running: boolean,
): string | undefined {
  const starts = subagents.flatMap((subagent) =>
    subagent.startedAt === undefined ? [] : [subagent.startedAt],
  );
  if (!starts.length) {
    // A notice-only run has no observable launch time, but may still report its own duration.
    const durations = subagents.flatMap((subagent) =>
      subagent.durationMs === undefined ? [] : [subagent.durationMs],
    );
    return durations.length ? formatDuration(Math.max(...durations)) : undefined;
  }
  const ends = subagents.flatMap((subagent) => {
    if (subagent.endedAt !== undefined) return [subagent.endedAt];
    if (subagent.startedAt !== undefined && subagent.durationMs !== undefined) {
      return [subagent.startedAt + subagent.durationMs];
    }
    return [];
  });
  const start = Math.min(...starts);
  const end = running || !ends.length ? now : Math.max(...ends);
  if (end <= start) return undefined;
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

function SubagentReportView({
  report,
  cwd,
  id,
}: {
  report: SubagentReport;
  cwd?: string;
  id: string;
}) {
  const hasSummary = report.summary.trim().length > 0;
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
      {hasSummary && (
        <div className="subagent-report-text" tabIndex={0} aria-label="Subagent result">
          <Markdown text={report.summary} cwd={cwd} />
        </div>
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
              {child.artifactPath && <PathLine label="Output artifact" path={child.artifactPath} />}
            </li>
          ))}
        </ul>
      )}
      {report.paths.map((entry) => (
        <PathLine key={entry.label} label={entry.label} path={entry.path} />
      ))}
      {!hasSummary && !report.error && report.children.length === 0 && (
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

/** In-progress rows reveal their full delegated prompt; finished rows reveal their result. */
function hasExpandablePrompt(subagent: SessionSubagent): boolean {
  return !TERMINAL_STATUSES.has(subagent.status) && Boolean(subagent.prompt);
}

function isExpandableSubagent(subagent: SessionSubagent): boolean {
  return hasReadableReport(subagent.report) || hasExpandablePrompt(subagent);
}

function SubagentRow({
  subagent,
  cwd,
  expanded,
  onToggle,
}: {
  subagent: SessionSubagent;
  cwd?: string;
  expanded: boolean;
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
  const hasReport = hasReadableReport(report);
  const prompt = hasExpandablePrompt(subagent) ? subagent.prompt : undefined;
  const expandable = hasReport || Boolean(prompt);
  const disclosureLabel = hasReport ? 'result from' : 'prompt for';

  const content = (
    <>
      <span className="subagent-panel-subject">
        <span className="task-panel-subject">{subject}</span>
        {showAgent && <span className="subagent-panel-type">{subagent.agent}</span>}
        {task && <span className="subagent-panel-task">{task}</span>}
      </span>
      {hasReport && <ResultMarkIcon />}
      <SubagentStatusIcon status={subagent.status} />
    </>
  );

  return (
    <li
      className={`task-panel-item subagent-panel-item ${subagent.status}${expanded ? ' is-expanded' : ''}`}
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
          {report && hasReport && (
            <SubagentReportView report={report} cwd={cwd} id={`${bodyId}-report`} />
          )}
        </div>
      )}
    </li>
  );
}

export function SubagentPanel({ items, cwd }: { items: TranscriptItem[]; cwd?: string }) {
  const subagents = useMemo(() => projectSubagents(items), [items]);
  // The panel starts collapsed so the header never steals transcript height until asked.
  const [expanded, setExpanded] = useState(false);
  const [expandedRow, setExpandedRow] = useState<string>();
  const panelRef = useRef<HTMLElement>(null);
  const listId = useId();
  const running = subagents.some((subagent) => !TERMINAL_STATUSES.has(subagent.status));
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
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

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
  const counts = (['running', 'completed', 'failed', 'paused', 'stopped'] as const)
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
  const elapsed = fleetElapsed(subagents, now, running);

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
          {runningNames && <span className="subagent-panel-running">{runningNames}</span>}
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
            onToggle={() =>
              setExpandedRow((current) => (current === subagent.key ? undefined : subagent.key))
            }
          />
        ))}
      </ul>
    </section>
  );
}
