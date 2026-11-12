// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SubmitButton } from './SubmitButton';

describe('SubmitButton', () => {
  it('integrates working status and is not pressable', () => {
    const onSubmit = vi.fn();
    render(<SubmitButton status="working" disabled onSubmit={onSubmit} />);
    const button = screen.getByRole('button', { name: 'Working' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(button.className).toContain('working');
    fireEvent.click(button);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('offers Send only for ready states', () => {
    const onSubmit = vi.fn();
    render(<SubmitButton status="idle" disabled={false} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send prompt' }));
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('distinguishes blocked input from working', () => {
    render(<SubmitButton status="blocked" disabled onSubmit={() => undefined} />);
    expect(
      (screen.getByRole('button', { name: 'Input needed' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
