// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SubmitButton } from './SubmitButton';

afterEach(() => cleanup());

function props() {
  return { disabled: false, onSubmit: vi.fn(), onStop: vi.fn() };
}

describe('SubmitButton', () => {
  it('shows a stop icon and stops the current turn while working', () => {
    const viewProps = props();
    render(<SubmitButton status="working" {...viewProps} />);
    const button = screen.getByRole('button', { name: 'Stop current turn' });

    expect(button.className).toContain('working');
    expect(button.textContent).toBe('■');
    fireEvent.click(button);
    expect(viewProps.onStop).toHaveBeenCalledOnce();
    expect(viewProps.onSubmit).not.toHaveBeenCalled();
  });

  it.each(['idle', 'done', 'error'] as const)('offers a send icon while %s', (status) => {
    const viewProps = props();
    render(<SubmitButton status={status} {...viewProps} />);
    const button = screen.getByRole('button', { name: 'Send prompt' });

    expect(button.textContent).toBe('↑');
    fireEvent.click(button);
    expect(viewProps.onSubmit).toHaveBeenCalledOnce();
    expect(viewProps.onStop).not.toHaveBeenCalled();
  });

  it('distinguishes blocked input from working with an icon', () => {
    render(<SubmitButton status="blocked" {...props()} disabled />);
    const button = screen.getByRole('button', { name: 'Input needed' });

    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(button.textContent).toBe('!');
  });
});
