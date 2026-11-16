import { useEffect, useId, useState } from 'react';

import type { ToolItem } from '../shared/types';
import { SubagentStatusIcon, type SubagentStatus } from './SubagentStatusIcon';

type RecordValue = Record<string, unknown>;

interface ActionPresentation {
  operation: string;
  target?: string;
  outcome?: string;
}

const OPERATION_OVERRIDES: Record<string, string> = {
  list: 'List agents',
  get: 'Read agent',
  models: 'List models',
  'children.list': 'List retained children',
  guide: 'Read guide',
  validate: 'Validate workflow',
  'debug.run': 'Debug run',
  'grant-spawn-budget': 'Grant spawn budget',
  interrupt: 'Interrupt run',
  resume: 'Resume run',
  steer: 'Steer run',
  stop: 'Stop run',
  'command.status': 'Check command',
  'command.yield': 'Yield command',
  'command.cancel': 'Cancel command',
  dismiss: 'Dismiss run',
  doctor: 'Run diagnostics',
  'worktree.discard': 'Discard worktrees',
  'worktree.cleanup': 'Clean up worktrees',
};

function record(value: unknown): RecordValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as RecordValue)
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function resultText(tool: ToolItem): string {
  return (
    tool.result
      ?.flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
      .trim() ?? ''
  );
}

function option(tool: ToolItem, key: string): unknown {
  const options = record(tool.arguments.options);
  return tool.arguments[key] ?? options?.[key];
}

function shortId(value: string): string {
  return /^[0-9a-f]{8}-[0-9a-f-]{20,}$/i.test(value) ? value.slice(0, 8) : value;
}

function humanize(value: string): string {
  const words = value
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[._-]+/g, ' ')
    .toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Manage subagents';
}

function operationFor(tool: ToolItem, action: string): string {
  if (action === 'status') {
    const view = text(option(tool, 'view'));
    if (view === 'fleet') return 'Fleet status';
    if (view === 'transcript') return 'Read transcript';
    return 'Run status';
  }
  const override = OPERATION_OVERRIDES[action];
  if (override) return override;
  const separator = action.lastIndexOf('.');
  if (separator > 0) {
    const namespace = action.slice(0, separator);
    const verb = humanize(action.slice(separator + 1));
    return `${verb} ${humanize(namespace).toLowerCase()}`;
  }
  return humanize(action);
}

function targetFor(tool: ToolItem, action: string): string | undefined {
  if (action === 'guide') return text(option(tool, 'topic')) ?? 'overview';
  const direct =
    text(tool.arguments.agent) ?? text(tool.arguments.id) ?? text(tool.arguments.runId);
  if (direct) return shortId(direct);
  const mission = text(option(tool, 'missionId'));
  if (mission) return shortId(mission);
  if (action.startsWith('project.') || action.startsWith('worktree.')) {
    const path = text(option(tool, 'cwd')) ?? text(option(tool, 'repo'));
    return path?.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  }
  return undefined;
}

function parseJson(value: string): RecordValue | undefined {
  if (!value) return undefined;
  try {
    return record(JSON.parse(value));
  } catch {
    return undefined;
  }
}

function issueText(issue: unknown): string {
  const direct = text(issue);
  if (direct) return direct;
  const value = record(issue);
  if (!value) return String(issue);
  const message =
    text(value.message) ?? text(value.error) ?? text(value.code) ?? 'Validation issue';
  const location = [value.path, value.line, value.column]
    .filter((part) => typeof part === 'string' || typeof part === 'number')
    .join(':');
  return location ? `${location}: ${message}` : message;
}

function issues(payload: RecordValue | undefined, key: 'errors' | 'warnings'): unknown[] {
  const value = payload?.[key];
  return Array.isArray(value) ? value : [];
}

function validationOutcome(payload: RecordValue | undefined): string | undefined {
  if (!payload) return undefined;
  const errorCount = issues(payload, 'errors').length;
  if (payload.ok === true) return 'Valid';
  if (payload.ok === false || errorCount) {
    const count = errorCount || 1;
    return `Failed · ${count} ${count === 1 ? 'error' : 'errors'}`;
  }
  return undefined;
}

function statusOutcome(result: string): string | undefined {
  const state = /^State:\s*(.+)$/m.exec(result)?.[1]?.trim();
  if (state) return state;
  const fleet = /^Subagent fleet:\s*(\d+) tracked$/m.exec(result)?.[1];
  if (fleet) return `${fleet} tracked`;
  const active = /^Active async runs:\s*(\d+)$/m.exec(result)?.[1];
  if (active) return `${active} active`;
  if (/^No active subagent fleet/m.test(result) || /^No active async runs/m.test(result)) {
    return 'No active runs';
  }
  return undefined;
}

function steeringOutcome(tool: ToolItem, result: string): string | undefined {
  const steering = record(record(tool.details)?.steering);
  const status = text(steering?.deliveryStatus) ?? text(steering?.state);
  if (status) return humanize(status);
  const receipt = /^(Steering|Follow-up)\s+([a-z-]+)/im.exec(result)?.[2];
  return receipt ? humanize(receipt) : undefined;
}

function resumeOutcome(result: string): string | undefined {
  const revived = /^Revived run:\s*(\S+)$/m.exec(result)?.[1];
  if (revived) return `New run ${shortId(revived)}`;
  const workflow = /^Resumed workflow '[^']+' as (\S+)\.$/m.exec(result)?.[1];
  return workflow ? `New run ${shortId(workflow)}` : undefined;
}

interface CommandSnapshot {
  id: string;
  state: string;
  output?: string;
}

function commands(payload: RecordValue | undefined): CommandSnapshot[] {
  const values = payload?.commands;
  if (!Array.isArray(values)) return [];
  return values.flatMap((value, index) => {
    const command = record(value);
    if (!command) return [];
    return [
      {
        id: text(command.toolCallId) ?? `Command ${index + 1}`,
        state: text(command.state) ?? 'unknown',
        ...(text(command.output) ? { output: text(command.output) } : {}),
      },
    ];
  });
}

function commandOutcome(action: string, payload: RecordValue | undefined): string | undefined {
  if (!payload) return undefined;
  const rows = commands(payload);
  const latest = rows.at(-1);
  if (latest) return humanize(latest.state);
  if (action === 'command.status') return 'No commands';
  return undefined;
}

function presentation(tool: ToolItem): ActionPresentation {
  const action = text(tool.arguments.action) ?? 'unknown';
  const result = resultText(tool);
  const payload = parseJson(result);
  let outcome: string | undefined;
  if (tool.status === 'running') outcome = 'Running';
  else if (action === 'validate') outcome = validationOutcome(payload);
  else if (action === 'status') outcome = statusOutcome(result);
  else if (action === 'steer') outcome = steeringOutcome(tool, result);
  else if (action === 'resume') outcome = resumeOutcome(result);
  else if (action.startsWith('command.')) outcome = commandOutcome(action, payload);
  if (tool.status === 'error') outcome ??= 'Failed';
  return { operation: operationFor(tool, action), target: targetFor(tool, action), outcome };
}

function ValidationReport({ payload }: { payload: RecordValue | undefined }) {
  const errors = issues(payload, 'errors');
  const warnings = issues(payload, 'warnings');
  if (!payload) return null;
  return (
    <div className="subagent-action-validation">
      {payload.ok === true && <p>Workflow validation passed.</p>}
      {payload.ok === false && errors.length === 0 && <p>Workflow validation failed.</p>}
      {(['errors', 'warnings'] as const).map((key) => {
        const rows = key === 'errors' ? errors : warnings;
        if (!rows.length) return null;
        return (
          <section
            key={key}
            aria-label={key === 'errors' ? 'Validation errors' : 'Validation warnings'}
          >
            <h4>{key === 'errors' ? 'Errors' : 'Warnings'}</h4>
            <ul>
              {rows.map((issue, index) => (
                <li key={index}>{issueText(issue)}</li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function CommandReport({ payload }: { payload: RecordValue | undefined }) {
  const rows = commands(payload);
  if (!rows.length) return <p>No command snapshots were returned.</p>;
  return (
    <ul className="subagent-action-commands">
      {rows.map((command) => (
        <li key={command.id}>
          <div>
            <code>{command.id}</code>
            <span>{humanize(command.state)}</span>
          </div>
          {command.output && <pre className="tool-scroll">{command.output}</pre>}
        </li>
      ))}
    </ul>
  );
}

function statusIcon(
  tool: ToolItem,
  action: string,
  outcome: string | undefined,
): SubagentStatus | undefined {
  if (tool.status === 'running') return 'running';
  if (tool.status === 'error') return 'failed';
  if (action !== 'status') return undefined;
  switch (outcome?.toLowerCase()) {
    case 'running':
      return 'running';
    case 'complete':
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'paused':
      return 'paused';
    case 'stopped':
      return 'stopped';
    default:
      return undefined;
  }
}

export function isSubagentActionTool(tool: ToolItem): boolean {
  return tool.name.toLowerCase() === 'subagent' && typeof tool.arguments.action === 'string';
}

export function SubagentActionCard({ tool }: { tool: ToolItem }) {
  const [expanded, setExpanded] = useState(tool.status === 'error');
  const bodyId = useId();
  const summary = presentation(tool);
  const result = resultText(tool);
  const action = text(tool.arguments.action) ?? 'unknown';
  const payload = parseJson(result);
  const icon = statusIcon(tool, action, summary.outcome);
  const outcome = icon
    ? action === 'status'
      ? undefined
      : summary.outcome?.replace(/^Failed(?:\s*·\s*)?/, '') || undefined
    : summary.outcome;
  const label = [summary.operation, summary.target].filter(Boolean).join(' ');

  useEffect(() => {
    if (tool.status === 'error') setExpanded(true);
  }, [tool.status]);

  return (
    <article
      className={`tool-call subagent-action ${tool.status}${expanded ? '' : ' is-collapsed'}`}
      aria-label={label}
    >
      <header className="tool-heading">
        <button
          type="button"
          className="tool-card-toggle"
          aria-expanded={expanded}
          aria-controls={bodyId}
          aria-label={`${label}: ${expanded ? 'Hide details' : 'Show details'}`}
          onClick={() => setExpanded((current) => !current)}
        >
          <span className="tool-title">
            <strong>{summary.operation}</strong>
            {summary.target && <code>{summary.target}</code>}
          </span>
          {outcome && <span className="subagent-action-outcome">{outcome}</span>}
          {icon && <SubagentStatusIcon status={icon} />}
          <span className="tool-disclosure">{expanded ? 'Hide' : 'Details'}</span>
        </button>
      </header>
      {expanded && (
        <div className="tool-body subagent-action-body" id={bodyId}>
          {tool.status === 'error' && (action !== 'validate' || !payload) && (
            <p className="subagent-action-error" role="alert">
              {result || 'The subagent action failed.'}
            </p>
          )}
          {action === 'validate' && payload ? (
            <ValidationReport payload={payload} />
          ) : action.startsWith('command.') && tool.status !== 'error' ? (
            <CommandReport payload={payload} />
          ) : tool.status !== 'error' && result ? (
            <pre className="tool-scroll" tabIndex={0} aria-label="Result">
              {result}
            </pre>
          ) : null}
          {tool.status === 'running' && !result && <p>Action in progress…</p>}
          <details className="subagent-action-technical">
            <summary>Technical details</summary>
            <div className="tool-section-label">Arguments</div>
            <pre className="tool-scroll" tabIndex={0} aria-label="Arguments">
              {JSON.stringify(tool.arguments, null, 2)}
            </pre>
            {(action === 'validate' || action.startsWith('command.')) && result && (
              <>
                <div className="tool-section-label">Raw result</div>
                <pre className="tool-scroll" tabIndex={0} aria-label="Raw result">
                  {JSON.stringify(payload ?? result, null, 2)}
                </pre>
              </>
            )}
            {tool.details !== undefined && (
              <>
                <div className="tool-section-label">Structured metadata</div>
                <pre className="tool-scroll" tabIndex={0} aria-label="Structured metadata">
                  {JSON.stringify(tool.details, null, 2)}
                </pre>
              </>
            )}
          </details>
        </div>
      )}
    </article>
  );
}
