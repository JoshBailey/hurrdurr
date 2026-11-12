import type { AgentStatus } from '../shared/types';
import { STATUS_DESCRIPTIONS } from './StatusBadge';

const STATUS_LABELS: Record<AgentStatus, string> = {
  idle: 'Send',
  working: 'Working',
  blocked: 'Input needed',
  done: 'Send',
  error: 'Send',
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
  const canPrompt = status === 'idle' || status === 'done' || status === 'error';

  return (
    <button
      className={`send-button ${status}`}
      type="button"
      onClick={onSubmit}
      disabled={disabled}
      aria-label={canPrompt ? 'Send prompt' : STATUS_LABELS[status]}
      title={STATUS_DESCRIPTIONS[status]}
    >
      {canPrompt ? (
        <span aria-hidden="true">↑</span>
      ) : (
        <span className="submit-status-dot" aria-hidden="true" />
      )}
      <span>{STATUS_LABELS[status]}</span>
    </button>
  );
}
