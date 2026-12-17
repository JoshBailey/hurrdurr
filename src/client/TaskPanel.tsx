import { useEffect, useId, useMemo, useRef, useState } from 'react';

import type { ToolItem, TranscriptItem } from '../shared/types';

interface SessionTask {
  key: string;
  subject: string;
  status: string;
}

export interface TaskInfo {
  id: string;
  subject: string;
  status: string;
  description?: string;
}

function taskStatusClass(status: string): string {
  return ['pending', 'creating', 'in_progress', 'completed', 'deleted'].includes(status)
    ? status
    : 'updated';
}

function taskStatusLabel(status: string): string {
  return status === 'creating'
    ? 'Creating'
    : status === 'in_progress'
      ? 'In progress'
      : status === 'pending'
        ? 'Pending'
        : status === 'completed'
          ? 'Completed'
          : status === 'deleted'
            ? 'Deleted'
            : status === 'unknown'
              ? 'Unknown'
              : 'Updated';
}

export function TaskStatusBadge({ status }: { status: string }) {
  return <span className={`task-state ${taskStatusClass(status)}`}>{taskStatusLabel(status)}</span>;
}

function TaskStatusIcon({ status }: { status: string }) {
  const icon =
    status === 'completed'
      ? '✓'
      : status === 'deleted'
        ? '×'
        : status === 'unknown'
          ? '?'
          : status === 'pending'
            ? '○'
            : '•';
  const label = taskStatusLabel(status);
  const active = status === 'creating' || status === 'in_progress';
  return (
    <span className="task-status-icon" role="img" aria-label={label} title={label}>
      {active ? <span className="status-dot" aria-hidden="true" /> : icon}
    </span>
  );
}

function argumentTaskId(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const id = String(value).replace(/^#/, '').trim();
  return id || undefined;
}

export function taskResultText(tool: ToolItem): string {
  return (
    tool.result?.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n') ?? ''
  );
}

export function parseTaskListResult(result: string): TaskInfo[] | undefined {
  if (/^no tasks found\.?$/i.test(result.trim())) return [];
  const lines = result.split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) return undefined;
  const tasks = lines.map((line) => {
    const match = /^#(\d+) \[([^\]]+)\]\s+(.+)$/.exec(line);
    return match?.[1] && match[2] && match[3]
      ? { id: match[1], status: match[2], subject: match[3] }
      : undefined;
  });
  return tasks.every((task): task is TaskInfo => task !== undefined) ? tasks : undefined;
}

export function parseTaskGetResult(result: string): TaskInfo | undefined {
  const lines = result.split(/\r?\n/);
  const header = /^Task #(\d+):\s*(.*)$/.exec(lines[0] ?? '');
  if (!header?.[1] || header[2] === undefined) return undefined;
  let status = 'unknown';
  let description: string | undefined;
  for (const line of lines.slice(1)) {
    if (description !== undefined) {
      description += `\n${line}`;
      continue;
    }
    const statusMatch = /^Status:\s*(.*)$/.exec(line);
    if (statusMatch?.[1] !== undefined) {
      status = statusMatch[1];
      continue;
    }
    const descriptionMatch = /^Description:\s*(.*)$/.exec(line);
    if (descriptionMatch?.[1] !== undefined) description = descriptionMatch[1];
  }
  return {
    id: header[1],
    subject: header[2],
    status,
    ...(description !== undefined ? { description } : {}),
  };
}

/** Recognized task calls are projected into the panel instead of the chronological tool stream. */
export function isDedicatedTaskTool(item: TranscriptItem): boolean {
  if (item.type !== 'tool' || item.status === 'error') return false;
  const name = item.name.toLowerCase();
  if (name === 'taskcreate') return typeof item.arguments.subject === 'string';
  if (name === 'taskupdate') return argumentTaskId(item.arguments.taskId) !== undefined;
  if (item.status !== 'completed') return false;
  if (name === 'tasklist') return parseTaskListResult(taskResultText(item)) !== undefined;
  if (name === 'taskget') return parseTaskGetResult(taskResultText(item)) !== undefined;
  return false;
}

function projectTasks(items: TranscriptItem[]): SessionTask[] {
  let tasks = new Map<string, SessionTask>();

  for (const item of items) {
    if (item.type !== 'tool' || !isDedicatedTaskTool(item)) continue;
    const args = item.arguments;

    const name = item.name.toLowerCase();

    if (name === 'tasklist') {
      const listedTasks = parseTaskListResult(taskResultText(item)) ?? [];
      const snapshot = new Map<string, SessionTask>();
      for (const task of listedTasks) {
        snapshot.set(`task:${task.id}`, {
          key: `task:${task.id}`,
          subject: task.subject,
          status: task.status,
        });
      }
      tasks = snapshot;
      continue;
    }

    if (name === 'taskget') {
      const task = parseTaskGetResult(taskResultText(item));
      if (!task) continue;
      const key = `task:${task.id}`;
      if (task.status === 'deleted') {
        tasks.delete(key);
      } else {
        tasks.set(key, { key, subject: task.subject, status: task.status });
      }
      continue;
    }

    if (name === 'taskcreate') {
      const id = /\bTask #(\d+)\b/i.exec(taskResultText(item))?.[1];
      const key = id ? `task:${id}` : `creation:${item.callId}`;
      tasks.set(key, {
        key,
        subject: args.subject as string,
        status: item.status === 'running' ? 'creating' : 'pending',
      });
      continue;
    }

    // A running update has not changed the task yet. Its completed result will be projected on
    // the next transcript refresh; failed updates remain in the chronological tool stream.
    if (item.status !== 'completed') continue;
    const id = argumentTaskId(args.taskId) as string;
    const key = `task:${id}`;
    const previous = tasks.get(key);
    const subject = typeof args.subject === 'string' ? args.subject : previous?.subject;
    tasks.set(key, {
      key,
      subject: subject ?? `Task #${id}`,
      status: typeof args.status === 'string' ? args.status : (previous?.status ?? 'unknown'),
    });
  }

  return [...tasks.values()].filter((task) => task.status !== 'deleted');
}

export function TaskPanel({ items }: { items: TranscriptItem[] }) {
  const tasks = useMemo(() => projectTasks(items), [items]);
  const [expanded, setExpanded] = useState(true);
  const panelRef = useRef<HTMLElement>(null);
  const listId = useId();
  const stateRevision = tasks.map((task) => `${task.key}:${task.status}`).join('\n');

  useEffect(() => {
    const panel = panelRef.current;
    if (panel) panel.scrollTop = panel.scrollHeight;
  }, [stateRevision]);

  if (!tasks.length) return null;

  return (
    <section
      className="task-panel"
      aria-label="Session tasks"
      tabIndex={expanded ? 0 : -1}
      ref={panelRef}
    >
      <button
        className="task-panel-heading"
        type="button"
        aria-expanded={expanded}
        aria-controls={listId}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="subagent-panel-title">
          <span className="subagent-panel-chevron" aria-hidden="true">
            ▸
          </span>
          <strong>Tasks</strong>
        </span>
      </button>
      <ul className="task-panel-list" id={listId} aria-label="Task list" hidden={!expanded}>
        {tasks.map((task) => (
          <li className={`task-panel-item ${taskStatusClass(task.status)}`} key={task.key}>
            <span className="task-panel-subject">{task.subject}</span>
            <TaskStatusIcon status={task.status} />
          </li>
        ))}
      </ul>
    </section>
  );
}
