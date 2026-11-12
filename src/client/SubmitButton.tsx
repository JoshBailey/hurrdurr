import type { AgentStatus } from '../shared/types';
import { STATUS_DESCRIPTIONS } from './StatusBadge';

const STATUS_LABELS: Record<AgentStatus, string> = {
  idle: 'Send',
  working: 'Working',
  blocked: 'Input needed',
  done: 'Send',
  error: 'Error',
  unknown: 'Not ready',
};

export function SubmitButton({
  status,
  disabled,
  onSubmit,
}: {
  status: AgentStatus;
  disabled: boolean;
  onSubmit: () => void;
}) {
  return (
    <button
      className={`send-button ${status}`}
      type="button"
      onClick={onSubmit}
      disabled={disabled}
      aria-label={status === 'idle' || status === 'done' ? 'Send prompt' : STATUS_LABELS[status]}
      title={STATUS_DESCRIPTIONS[status]}
    >
      {status === 'idle' || status === 'done' ? (
        <span aria-hidden="true">↑</span>
      ) : (
        <span className="submit-status-dot" aria-hidden="true" />
      )}
      <span>{STATUS_LABELS[status]}</span>
    </button>
  );
}
