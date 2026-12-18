import type { SubagentActivityState } from '../shared/types';

export type SubagentStatus = SubagentActivityState;

const LABELS: Record<SubagentStatus, string> = {
  queued: 'Queued',
  running: 'Running',
  paused: 'Paused',
  attention: 'Needs attention',
  partial: 'Partially complete',
  completed: 'Completed',
  failed: 'Failed',
  stopped: 'Stopped',
  unknown: 'State unavailable',
};

const GLYPHS: Partial<Record<SubagentStatus, string>> = {
  attention: '⚠',
  partial: '◐',
  completed: '✓',
  failed: '×',
  paused: 'Ⅱ',
  stopped: '■',
  unknown: '?',
};

export function SubagentStatusIcon({ status }: { status: SubagentStatus }) {
  const label = LABELS[status];
  const glyph = GLYPHS[status];
  return (
    <span
      className={`task-status-icon subagent-status-icon ${status}`}
      role="img"
      aria-label={label}
      title={label}
    >
      {status === 'running' ? (
        <span className="status-dot" aria-hidden="true" />
      ) : status === 'queued' ? (
        <span className="status-dot status-dot-hollow" aria-hidden="true" />
      ) : (
        glyph
      )}
    </span>
  );
}
