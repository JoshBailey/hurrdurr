import type { NotificationControls } from './useNotifications';

function BellIcon({ muted }: { muted: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" width="18" height="18" focusable="false">
      <path
        d="M8 1.7a4.1 4.1 0 0 0-4.1 4.1v2.6l-1 1.8a.7.7 0 0 0 .6 1.1h9a.7.7 0 0 0 .6-1.1l-1-1.8V5.8A4.1 4.1 0 0 0 8 1.7Zm0 12.6c.8 0 1.5-.5 1.8-1.2H6.2c.3.7 1 1.2 1.8 1.2Z"
        fill="currentColor"
      />
      {muted && (
        <path
          d="M2.4 2.4 13.6 13.6"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

/**
 * The browser requires a user gesture before it will ask for notification permission, so
 * the request lives on this button rather than running when the app loads.
 */
export function NotificationToggle({ controls }: { controls: NotificationControls }) {
  const { state, enabled, enable, disable } = controls;
  if (state === 'unsupported') return null;

  const blocked = state === 'denied';
  const active = state === 'granted' && enabled;
  const label = blocked
    ? 'Notifications blocked'
    : active
      ? 'Turn off session notifications'
      : 'Enable session notifications';
  const hint = blocked
    ? 'Allow notifications for Hurrdurr in your browser settings to be alerted when a session finishes.'
    : active
      ? 'Notifications are on for sessions that finish or need input while you are elsewhere.'
      : 'Get notified when a session finishes or needs your input.';

  return (
    <button
      className={`icon-button notification-toggle${active ? ' active' : ''}`}
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={hint}
      disabled={blocked}
      onClick={() => (active ? disable() : void enable())}
    >
      <BellIcon muted={!active} />
    </button>
  );
}
