// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NotificationToggle } from './NotificationToggle';
import type { NotificationControls } from './useNotifications';

function controls(overrides: Partial<NotificationControls> = {}): NotificationControls {
  return {
    state: 'granted',
    enabled: true,
    enable: vi.fn().mockResolvedValue(undefined),
    disable: vi.fn(),
    test: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

afterEach(() => cleanup());

describe('NotificationToggle', () => {
  it('is hidden when the browser cannot show notifications', () => {
    const { container } = render(
      <NotificationToggle controls={controls({ state: 'unsupported' })} />,
    );

    expect(container.querySelector('button')).toBeNull();
  });

  it('asks to enable notifications when permission has not been granted', () => {
    const props = controls({ state: 'default', enabled: true });
    render(<NotificationToggle controls={props} />);

    const button = screen.getByRole('button', { name: 'Enable session notifications' });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button);

    expect(props.enable).toHaveBeenCalledTimes(1);
    expect(props.disable).not.toHaveBeenCalled();
  });

  it('mutes notifications once they are on', () => {
    const props = controls();
    render(<NotificationToggle controls={props} />);

    const button = screen.getByRole('button', { name: 'Turn off session notifications' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button);

    expect(props.disable).toHaveBeenCalledTimes(1);
  });

  it('turns notifications back on without asking for permission again', () => {
    const props = controls({ enabled: false });
    render(<NotificationToggle controls={props} />);

    fireEvent.click(screen.getByRole('button', { name: 'Enable session notifications' }));

    expect(props.enable).toHaveBeenCalledTimes(1);
  });

  it('explains a blocked permission instead of offering a dead control', () => {
    const props = controls({ state: 'denied', enabled: false });
    render(<NotificationToggle controls={props} />);

    const button = screen.getByRole('button', { name: 'Notifications blocked' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(button.getAttribute('title')).toContain('browser settings');
  });

  it('offers a delivery test only while notifications are on', () => {
    const props = controls();
    const { rerender } = render(<NotificationToggle controls={props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(props.test).toHaveBeenCalledTimes(1);

    rerender(<NotificationToggle controls={controls({ enabled: false })} />);
    expect(screen.queryByRole('button', { name: 'Test' })).toBeNull();
  });

  it('shows the result of the last attempt', () => {
    render(
      <NotificationToggle
        controls={controls({ message: 'Test notification sent. Check your phone.' })}
      />,
    );

    expect(screen.getByRole('status').textContent).toContain('Test notification sent');
  });
});
