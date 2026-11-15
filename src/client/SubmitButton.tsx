import type { AgentStatus } from '../shared/types';
import { STATUS_DESCRIPTIONS } from './StatusBadge';

const STATUS_LABELS: Record<AgentStatus, string> = {
  idle: 'Send prompt',
  working: 'Stop current turn',
  blocked: 'Input needed',
  done: 'Send prompt',
  error: 'Send prompt',
  unknown: 'Not ready',
};

const STATUS_ICONS: Record<AgentStatus, string> = {
  idle: '↑',
  working: '■',
  blocked: '!',
  done: '↑',
  error: '↑',
  unknown: '?',
};

export function SubmitButton({
  status,
  disabled,
  onSubmit,
  onStop,
}: {
  status: AgentStatus;
  disabled: boolean;
  onSubmit: () => void;
  onStop: () => void;
}) {
  const working = status === 'working';
  const label = STATUS_LABELS[status];

  return (
    <button
      className={`send-button ${status}`}
      type="button"
      onClick={working ? onStop : onSubmit}
      disabled={disabled}
      aria-label={label}
      title={working ? label : STATUS_DESCRIPTIONS[status]}
    >
      <span className="submit-status-icon" aria-hidden="true">
        {STATUS_ICONS[status]}
      </span>
    </button>
  );
}
