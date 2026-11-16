import { useEffect, useRef } from 'react';

import type { MessageItem, ToolItem, TranscriptItem } from '../shared/types';

export type SubagentStatus = 'running' | 'completed' | 'failed' | 'paused' | 'stopped';

interface SessionSubagent {
  key: string;
  label: string;
  agent: string;
  status: SubagentStatus;
}

interface SubagentRun extends SessionSubagent {
  children: SessionSubagent[];
}

const PROGRESS_MESSAGE_TYPES = new Set(['subagent-notify', 'subagent-incremental-child-notify']);
const TERMINAL_STATUSES = new Set<SubagentStatus>(['completed', 'failed', 'paused', 'stopped']);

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
    const key = text(task.key) ?? `task-${index}`;
    return [{ key: `workflow:${key}`, label, agent: text(task.agent) ?? 'Subagent', status }];
  });
}

interface WorkflowChild {
  key: string;
  runId?: string;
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
        key: `workflow:${childId}`,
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
        candidate.key === child.key || (child.runId && candidate.key === `run:${child.runId}`),
    );
    if (existing) {
      existing.label = child.label;
      existing.agent = child.agent;
      existing.status = child.status;
      if (child.runId) existing.key = `run:${child.runId}`;
    } else {
      run.children.push({
        key: child.key,
        label: child.label,
        agent: child.agent,
        status: child.status,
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
    const key = workflowKey
      ? `workflow:${workflowKey}`
      : childRunId
        ? `run:${childRunId}`
        : undefined;
    const agent = text(child.agent);
    if (!key) continue;
    const existing = run.children.find(
      (candidate) =>
        candidate.key === key ||
        (childRunId && candidate.key === `run:${childRunId}`) ||
        (workflowKey && candidate.key === `workflow:${workflowKey}`),
    );
    if (existing) {
      existing.status = status;
      if (agent) existing.agent = agent;
      if (workflowKey) existing.key = key;
    } else {
      run.children.push({
        key,
        label: agent ?? workflowKey ?? run.label,
        agent: agent ?? 'Subagent',
        status,
      });
    }
  }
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
      const run: SubagentRun = {
        key: id ? `run:${id}` : `call:${item.callId}`,
        label,
        agent: text(item.arguments.agent) ?? label,
        status,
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
            label: text(notification.agent) ?? 'Subagent',
            agent: text(notification.agent) ?? 'Subagent',
            status,
            children: [],
          };
          runs.set(key, run);
          if (id) runsById.set(id, run);
        }
        run.status = status;
        updateReportedChildren(run, notification);
        settleChildren(run, status);
      }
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

  return [...runs.values()].flatMap((run) =>
    run.children.length
      ? run.children.map((child) => ({ ...child, key: `${run.key}:${child.key}` }))
      : [{ key: run.key, label: run.label, agent: run.agent, status: run.status }],
  );
}

function SubagentStatusIcon({ status }: { status: SubagentStatus }) {
  const label =
    status === 'completed'
      ? 'Completed'
      : status === 'failed'
        ? 'Failed'
        : status === 'paused'
          ? 'Paused'
          : status === 'stopped'
            ? 'Stopped'
            : 'Running';
  const icon =
    status === 'completed'
      ? '✓'
      : status === 'failed'
        ? '×'
        : status === 'paused'
          ? 'Ⅱ'
          : status === 'stopped'
            ? '■'
            : '';
  return (
    <span
      className="task-status-icon subagent-status-icon"
      role="img"
      aria-label={label}
      title={label}
    >
      {status === 'running' ? <span className="status-dot" aria-hidden="true" /> : icon}
    </span>
  );
}

export function SubagentPanel({ items }: { items: TranscriptItem[] }) {
  const subagents = projectSubagents(items);
  const panelRef = useRef<HTMLElement>(null);
  const stateRevision = subagents
    .map((subagent) => `${subagent.key}:${subagent.status}`)
    .join('\n');

  useEffect(() => {
    const panel = panelRef.current;
    if (panel) panel.scrollTop = panel.scrollHeight;
  }, [stateRevision]);

  if (!subagents.length) return null;

  const count = (status: SubagentStatus) =>
    subagents.filter((subagent) => subagent.status === status).length;
  const summary = (['running', 'completed', 'failed', 'paused', 'stopped'] as const)
    .map((status) => {
      const total = count(status);
      return total ? `${total} ${status}` : undefined;
    })
    .filter((part) => part !== undefined)
    .filter(Boolean)
    .join(' · ');

  return (
    <section
      className="task-panel subagent-panel"
      aria-label="Subagent progress"
      tabIndex={0}
      ref={panelRef}
    >
      <div className="subagent-panel-heading">
        <strong>Subagents</strong>
        <span aria-live="polite">{summary}</span>
      </div>
      <ul className="task-panel-list subagent-panel-list" aria-label="Subagent list">
        {subagents.map((subagent) => (
          <li
            className={`task-panel-item subagent-panel-item ${subagent.status}`}
            key={subagent.key}
          >
            <span className="subagent-panel-subject">
              {subagent.label !== subagent.agent && (
                <span className="task-panel-subject">{subagent.label}</span>
              )}
              <span className="subagent-panel-type">{subagent.agent}</span>
            </span>
            <SubagentStatusIcon status={subagent.status} />
          </li>
        ))}
      </ul>
    </section>
  );
}
