export type SubagentStatus = 'running' | 'completed' | 'failed' | 'paused' | 'stopped';

export function SubagentStatusIcon({ status }: { status: SubagentStatus }) {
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
