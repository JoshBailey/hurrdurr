import { diffLines } from 'diff';
import { useId, useState } from 'react';
import type { ReactNode } from 'react';

import type { BashItem, DisplayContent, ToolItem } from '../shared/types';
import { DiffPatch } from './DiffPatch';

type ToolKind =
  | 'read'
  | 'edit'
  | 'write'
  | 'bash'
  | 'search'
  | 'fetch'
  | 'subagent'
  | 'task'
  | 'taskList'
  | 'taskGet'
  | 'generic';

interface Presentation {
  kind: ToolKind;
  action: string;
  target: string;
  consumed: ReadonlySet<string>;
}

interface EditPair {
  oldText: string;
  newText: string;
}

interface TaskInfo {
  id: string;
  subject: string;
  status: string;
  description?: string;
}

const SEARCH_TOOLS = new Set([
  'grep',
  'rg',
  'search',
  'web_search',
  'memory_search',
  'source_check',
]);
const FETCH_TOOLS = new Set(['fetch', 'fetch_content']);

function genericPresentation(tool: ToolItem): Presentation {
  return { kind: 'generic', action: tool.name, target: '', consumed: new Set() };
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

function stringArray(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string')
    ? value
    : undefined;
}

function readEditPairs(tool: ToolItem): EditPair[] | undefined {
  const { edits, oldText, newText } = tool.arguments;
  if (edits !== undefined) {
    if (!Array.isArray(edits)) return undefined;
    const pairs = edits.map((edit) => {
      if (!edit || typeof edit !== 'object') return undefined;
      const pair = edit as { oldText?: unknown; newText?: unknown };
      return typeof pair.oldText === 'string' && typeof pair.newText === 'string'
        ? { oldText: pair.oldText, newText: pair.newText }
        : undefined;
    });
    return pairs.every((pair): pair is EditPair => pair !== undefined) ? pairs : undefined;
  }
  if (oldText === undefined && newText === undefined) return [];
  return typeof oldText === 'string' && typeof newText === 'string'
    ? [{ oldText, newText }]
    : undefined;
}

function presentTool(tool: ToolItem): Presentation {
  const name = tool.name.toLowerCase();
  const args = tool.arguments;

  if (name === 'taskcreate' && typeof args.subject === 'string') {
    const action =
      tool.status === 'running'
        ? 'Creating task'
        : tool.status === 'error'
          ? 'Task creation failed'
          : 'Task created';
    return { kind: 'task', action, target: args.subject, consumed: new Set() };
  }

  if (
    name === 'taskupdate' &&
    (typeof args.taskId === 'string' || typeof args.taskId === 'number')
  ) {
    const action =
      tool.status === 'running'
        ? 'Updating task'
        : tool.status === 'error'
          ? 'Task update failed'
          : args.status === 'completed'
            ? 'Task completed'
            : args.status === 'deleted'
              ? 'Task deleted'
              : 'Task updated';
    const target = typeof args.subject === 'string' ? args.subject : `#${args.taskId}`;
    return { kind: 'task', action, target, consumed: new Set() };
  }

  if (name === 'tasklist') {
    const tasks =
      tool.status === 'completed' ? parseTaskListResult(taskResultText(tool)) : undefined;
    if (tool.status !== 'completed' || tasks) {
      const action =
        tool.status === 'running'
          ? 'Loading tasks'
          : tool.status === 'error'
            ? 'Task list failed'
            : 'Task list';
      const target = tasks ? `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}` : '';
      return { kind: 'taskList', action, target, consumed: new Set() };
    }
  }

  if (name === 'taskget') {
    const details =
      tool.status === 'completed' ? parseTaskGetResult(taskResultText(tool)) : undefined;
    if (tool.status !== 'completed' || details) {
      const action =
        tool.status === 'running'
          ? 'Loading task'
          : tool.status === 'error'
            ? 'Task lookup failed'
            : 'Task details';
      const target = details
        ? details.subject
        : typeof args.taskId === 'string' || typeof args.taskId === 'number'
          ? `#${args.taskId}`
          : '';
      return { kind: 'taskGet', action, target, consumed: new Set() };
    }
  }

  if (name === 'read' && typeof args.path === 'string') {
    const offset = positiveInteger(args.offset);
    const limit = positiveInteger(args.limit);
    let target = args.path;
    if (offset) target += `:${offset}`;
    if (limit) target += offset ? `–${offset + limit - 1}` : `:1–${limit}`;
    const consumed = new Set(['path']);
    if (offset) consumed.add('offset');
    if (limit) consumed.add('limit');
    return { kind: 'read', action: 'Read', target, consumed };
  }

  if (name === 'edit' && typeof args.path === 'string' && readEditPairs(tool)) {
    return {
      kind: 'edit',
      action: 'Edit',
      target: args.path,
      consumed: new Set(['path', 'edits', 'oldText', 'newText']),
    };
  }

  if (name === 'write' && typeof args.path === 'string' && typeof args.content === 'string') {
    return {
      kind: 'write',
      action: 'Write',
      target: args.path,
      consumed: new Set(['path', 'content']),
    };
  }

  if (name === 'bash' && typeof args.command === 'string') {
    return { kind: 'bash', action: 'Run', target: args.command, consumed: new Set(['command']) };
  }

  if (SEARCH_TOOLS.has(name)) {
    const targetKeys = ['query', 'pattern', 'claim', 'q', 'rg', 'grep'];
    const targetKey = targetKeys.find((key) => typeof args[key] === 'string');
    const queries = stringArray(args.queries);
    let target = targetKey ? (args[targetKey] as string) : queries?.join(' | ');
    if (target !== undefined) {
      const consumed = new Set<string>(targetKey ? [targetKey] : ['queries']);
      if (typeof args.path === 'string') {
        target += ` in ${args.path}`;
        consumed.add('path');
      }
      return { kind: 'search', action: 'Search', target, consumed };
    }
  }

  if (FETCH_TOOLS.has(name)) {
    const urls = stringArray(args.urls);
    const target = typeof args.url === 'string' ? args.url : urls?.join(' | ');
    if (target) {
      return {
        kind: 'fetch',
        action: 'Fetch',
        target,
        consumed: new Set([typeof args.url === 'string' ? 'url' : 'urls']),
      };
    }
  }

  if (name === 'subagent' && typeof args.task === 'string') {
    const consumed = new Set(['task']);
    if (typeof args.agent === 'string') consumed.add('agent');
    return {
      kind: 'subagent',
      action: 'Delegate',
      target: typeof args.agent === 'string' ? args.agent : args.task,
      consumed,
    };
  }

  return genericPresentation(tool);
}

function ToolSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="tool-section">
      <div className="tool-section-label">{label}</div>
      {children}
    </section>
  );
}

function ExpandableToolRegion({
  lineCount,
  label,
  children,
}: {
  lineCount: number;
  label: string;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const contentId = useId();
  const collapsible = lineCount > 10;
  const buttonText = expanded ? 'Show first 10 lines' : `Show all ${lineCount} lines`;
  return (
    <div className={`tool-region${collapsible ? ' has-expander' : ''}`}>
      <div
        id={contentId}
        className={`tool-region-content${collapsible && !expanded ? ' is-collapsed' : ''}`}
      >
        {children}
      </div>
      {collapsible && (
        <button
          className="tool-expand"
          type="button"
          aria-controls={contentId}
          aria-expanded={expanded}
          aria-label={`${buttonText}: ${label}`}
          onClick={() => setExpanded((current) => !current)}
        >
          {buttonText}
        </button>
      )}
    </div>
  );
}

function ToolText({ text, label }: { text: string; label: string }) {
  return (
    <ExpandableToolRegion lineCount={text.split('\n').length} label={label}>
      <pre className="tool-scroll" tabIndex={0} aria-label={label}>
        {text}
      </pre>
    </ExpandableToolRegion>
  );
}

function JsonSection({ value, label }: { value: unknown; label: string }) {
  return (
    <ToolSection label={label}>
      <ToolText text={JSON.stringify(value, null, 2)} label={label} />
    </ToolSection>
  );
}

function ToolOptions({ tool, consumed }: { tool: ToolItem; consumed: ReadonlySet<string> }) {
  const options = Object.fromEntries(
    Object.entries(tool.arguments).filter(([key]) => !consumed.has(key)),
  );
  return Object.keys(options).length ? <JsonSection value={options} label="Options" /> : null;
}

function taskResultText(tool: ToolItem): string {
  return (
    tool.result?.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n') ?? ''
  );
}

function parseTaskListResult(result: string): TaskInfo[] | undefined {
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

function parseTaskGetResult(result: string): TaskInfo | undefined {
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

function taskStatusClass(status: string): string {
  return ['pending', 'in_progress', 'completed', 'deleted'].includes(status) ? status : 'updated';
}

function TaskStatusBadge({ status }: { status: string }) {
  const label =
    status === 'in_progress'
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
  return <span className={`task-state ${taskStatusClass(status)}`}>{label}</span>;
}

function TaskListView({ tool }: { tool: ToolItem }) {
  if (tool.status === 'error') {
    return (
      <p className="task-error" role="alert">
        {taskResultText(tool)}
      </p>
    );
  }
  if (tool.status === 'running') return null;
  const tasks = parseTaskListResult(taskResultText(tool)) ?? [];
  if (!tasks.length) return <p className="task-empty">No tasks yet.</p>;
  return (
    <ul className="task-list-items">
      {tasks.map((task) => (
        <li className="task-list-item" key={task.id}>
          <div className="task-list-meta">
            <span className="task-id">#{task.id}</span>
            <TaskStatusBadge status={task.status} />
          </div>
          <p className="task-list-subject">{task.subject}</p>
        </li>
      ))}
    </ul>
  );
}

function TaskDetails({ tool }: { tool: ToolItem }) {
  const args = tool.arguments;
  const result = taskResultText(tool);
  const resultId = /task #(\d+)/i.exec(result)?.[1];
  const argumentId =
    typeof args.taskId === 'string' || typeof args.taskId === 'number'
      ? String(args.taskId)
      : undefined;
  const fetched =
    tool.name.toLowerCase() === 'taskget' && tool.status === 'completed'
      ? parseTaskGetResult(result)
      : undefined;
  const taskId = argumentId ?? fetched?.id ?? resultId;
  const isCreate = tool.name.toLowerCase() === 'taskcreate';
  const subject = typeof args.subject === 'string' ? args.subject : fetched?.subject;
  const status =
    fetched?.status ??
    (typeof args.status === 'string' ? args.status : isCreate ? 'pending' : 'updated');
  const description =
    typeof args.description === 'string' ? args.description : fetched?.description;
  return (
    <div className="task-details">
      <div className="task-meta">
        {taskId && (isCreate || subject) && (
          <span className="task-id">#{taskId.replace(/^#/, '')}</span>
        )}
        {tool.status === 'completed' && <TaskStatusBadge status={status} />}
      </div>
      {typeof description === 'string' && <p className="task-description">{description}</p>}
      {tool.status === 'error' && result && (
        <p className="task-error" role="alert">
          {result}
        </p>
      )}
    </div>
  );
}

function ChangedText({ oldText, newText, label }: EditPair & { label: string }) {
  const parts = diffLines(oldText, newText);
  const lineCount = parts.reduce(
    (count, part) => count + part.value.replace(/\n$/, '').split('\n').length,
    0,
  );
  return (
    <ExpandableToolRegion lineCount={lineCount} label={label}>
      <pre className="diff-view" aria-label={label} tabIndex={0}>
        {parts.flatMap((part, partIndex) =>
          part.value
            .replace(/\n$/, '')
            .split('\n')
            .map((line, lineIndex) => (
              <div
                className={`diff-line ${part.added ? 'added' : part.removed ? 'removed' : ''}`}
                key={`${partIndex}-${lineIndex}`}
              >
                {part.added ? '+ ' : part.removed ? '- ' : '  '}
                {line}
              </div>
            )),
        )}
      </pre>
    </ExpandableToolRegion>
  );
}

function ToolDiff({ tool }: { tool: ToolItem }) {
  const details = tool.details as { diff?: unknown; diffText?: unknown } | undefined;
  const diff = typeof details?.diff === 'string' ? details.diff : details?.diffText;
  if (typeof diff === 'string') {
    return (
      <ToolSection label="Diff">
        <ExpandableToolRegion lineCount={diff.split('\n').length} label="Changes">
          <DiffPatch diff={diff} label="Changes" />
        </ExpandableToolRegion>
      </ToolSection>
    );
  }

  const pairs = readEditPairs(tool) ?? [];
  return pairs.map((pair, index) => {
    const label = pairs.length > 1 ? `Change ${index + 1}` : 'Diff';
    return (
      <ToolSection label={label} key={index}>
        <ChangedText {...pair} label={label} />
      </ToolSection>
    );
  });
}

function ToolResult({ content, label = 'Result' }: { content: DisplayContent[]; label?: string }) {
  return content.map((block, index) => {
    const blockLabel = content.length > 1 ? `${label} ${index + 1}` : label;
    return (
      <ToolSection label={blockLabel} key={index}>
        {block.type === 'image' ? (
          <img
            className="message-image tool-result-image"
            src={`data:${block.mimeType};base64,${block.data}`}
            alt="Tool result attachment"
          />
        ) : (
          <ToolText text={block.text} label={blockLabel} />
        )}
      </ToolSection>
    );
  });
}

function SourceTruncation({ details }: { details: unknown }) {
  if (!details || typeof details !== 'object') return null;
  const value = details as {
    truncation?: { truncated?: unknown };
    fullOutputPath?: unknown;
  };
  if (value.truncation?.truncated !== true) return null;
  return (
    <p className="tool-notice" role="note">
      Pi truncated this output before it reached the transcript.
      {typeof value.fullOutputPath === 'string' && (
        <>
          {' '}
          Complete output: <code>{value.fullOutputPath}</code>
        </>
      )}
    </p>
  );
}

function CollapsibleToolHeader({
  action,
  target,
  status,
  expanded,
  controls,
  onToggle,
}: {
  action: string;
  target: string;
  status: string;
  expanded: boolean;
  controls: string;
  onToggle: () => void;
}) {
  const firstLine = target.split(/\r?\n/)[0] ?? '';
  const visibleTarget = expanded ? target : firstLine;
  const actionLabel = expanded ? 'Hide details' : 'Show details';
  return (
    <header className="tool-heading">
      <button
        className="tool-card-toggle"
        type="button"
        aria-expanded={expanded}
        aria-controls={controls}
        aria-label={`${action}${firstLine ? ` ${firstLine}` : ''}: ${actionLabel}`}
        onClick={onToggle}
      >
        <span className="tool-title">
          <strong>{action}</strong>
          {visibleTarget && <code>{visibleTarget}</code>}
        </span>
        {status && <span className="tool-status">{status}</span>}
        <span className="tool-disclosure">{expanded ? 'Hide' : 'Details'}</span>
      </button>
    </header>
  );
}

export function ToolCard({ tool }: { tool: ToolItem }) {
  const presentation = presentTool(tool);
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const { kind, action, target } = presentation;
  const label = target ? `${action} ${target}` : action;
  const isTask = kind === 'task' || kind === 'taskList' || kind === 'taskGet';
  const taskStatus = !isTask
    ? undefined
    : tool.status !== 'completed'
      ? tool.status
      : kind === 'taskList'
        ? 'list'
        : kind === 'taskGet'
          ? (parseTaskGetResult(taskResultText(tool))?.status ?? 'updated')
          : typeof tool.arguments.status === 'string'
            ? tool.arguments.status
            : tool.name.toLowerCase() === 'taskcreate'
              ? 'pending'
              : 'updated';
  const collapsible = kind === 'bash' || kind === 'read';
  const status = tool.status === 'completed' ? '' : tool.status === 'error' ? 'Failed' : 'Running';
  return (
    <article
      className={`tool-call ${tool.status}${taskStatus ? ` task-call task-${taskStatus}` : ''}${collapsible && !expanded ? ' is-collapsed' : ''}`}
      aria-label={label}
    >
      {collapsible ? (
        <CollapsibleToolHeader
          action={action}
          target={target}
          status={status}
          expanded={expanded}
          controls={bodyId}
          onToggle={() => setExpanded((current) => !current)}
        />
      ) : (
        <header className="tool-heading">
          <div className="tool-title" tabIndex={0}>
            <strong>{action}</strong>
            {target && <code>{target}</code>}
          </div>
          {!isTask && status && <span className="tool-status">{status}</span>}
        </header>
      )}
      {(!collapsible || expanded) && (
        <div className="tool-body" id={bodyId}>
          {kind === 'edit' && <ToolDiff tool={tool} />}
          {kind === 'write' && (
            <ToolSection label="Written content">
              <ToolText text={tool.arguments.content as string} label="Written content" />
            </ToolSection>
          )}
          {kind === 'subagent' && (
            <ToolSection label="Task">
              <ToolText text={tool.arguments.task as string} label="Delegated task" />
            </ToolSection>
          )}
          {kind === 'taskList' && <TaskListView tool={tool} />}
          {(kind === 'task' || kind === 'taskGet') && <TaskDetails tool={tool} />}
          {kind === 'generic' && <JsonSection value={tool.arguments} label="Arguments" />}
          <SourceTruncation details={tool.details} />
          {!isTask && tool.result?.length ? (
            <ToolResult
              content={tool.result}
              label={
                kind === 'bash'
                  ? 'Output'
                  : kind === 'read' || kind === 'fetch'
                    ? 'Content'
                    : kind === 'search'
                      ? 'Results'
                      : 'Result'
              }
            />
          ) : null}
          {!isTask && kind !== 'generic' && (
            <ToolOptions tool={tool} consumed={presentation.consumed} />
          )}
        </div>
      )}
    </article>
  );
}

export function BashCard({ item }: { item: BashItem }) {
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const failed = item.cancelled || (item.exitCode !== undefined && item.exitCode !== 0);
  const status = item.cancelled
    ? 'Cancelled'
    : item.exitCode === undefined
      ? 'Running'
      : item.exitCode !== 0
        ? `Exit ${item.exitCode}`
        : '';
  return (
    <article
      className={`tool-call ${failed ? 'error' : item.exitCode === undefined ? 'running' : 'completed'}${!expanded ? ' is-collapsed' : ''}`}
      aria-label={`Run ${item.command}`}
    >
      <CollapsibleToolHeader
        action="Run"
        target={item.command}
        status={status}
        expanded={expanded}
        controls={bodyId}
        onToggle={() => setExpanded((current) => !current)}
      />
      {expanded && (
        <div className="tool-body" id={bodyId}>
          {item.output && (
            <ToolSection label="Output">
              <ToolText text={item.output} label="Command output" />
            </ToolSection>
          )}
          {item.truncated && (
            <p className="tool-notice" role="note">
              Pi truncated this output before it reached the transcript.
            </p>
          )}
        </div>
      )}
    </article>
  );
}
