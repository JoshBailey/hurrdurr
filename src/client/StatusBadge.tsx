import type { AgentStatus } from '../shared/types';

const STATUS_LABELS: Record<AgentStatus, string> = {
  idle: 'Idle',
  working: 'Working',
  blocked: 'Input required',
  done: 'Done',
  error: 'Error',
  unknown: 'Status unknown',
};

export const STATUS_DESCRIPTIONS: Record<AgentStatus, string> = {
  idle: 'Ready for a prompt',
  working: 'Pi is processing your request',
  blocked: 'Review the approval or question below',
  done: 'Response ready; Pi can accept another prompt',
  error: 'Review the error above; Pi can accept another prompt',
  unknown: 'Prompt controls are disabled until Pi reports ready',
};

export function StatusBadge({ status, large = false }: { status: AgentStatus; large?: boolean }) {
  return (
    <span className={`status-badge ${status} ${large ? 'large' : ''}`}>
      <span className="status-dot" aria-hidden="true" />
      {STATUS_LABELS[status]}
    </span>
  );
}
