// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { NewSessionDialog } from './NewSessionDialog';

const projects = [
  { name: 'Alpha', path: '/tmp/alpha' },
  { name: 'Beta', path: '/tmp/beta' },
];

afterEach(() => cleanup());

describe('NewSessionDialog', () => {
  it('requires an explicit project selection before creating a session', () => {
    const onCreate = vi.fn();
    render(
      <NewSessionDialog projects={projects} busy={false} onCancel={vi.fn()} onCreate={onCreate} />,
    );

    const projectSelect = screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement;
    const startButton = screen.getByRole('button', { name: 'Start session' }) as HTMLButtonElement;

    expect(projectSelect.value).toBe('');
    expect(screen.getByRole('option', { name: 'Select a project' })).toBeDefined();
    expect(startButton.disabled).toBe(true);

    fireEvent.click(startButton);
    expect(onCreate).not.toHaveBeenCalled();

    fireEvent.change(projectSelect, { target: { value: '/tmp/beta' } });
    expect(startButton.disabled).toBe(false);

    fireEvent.click(startButton);
    expect(onCreate).toHaveBeenCalledWith({ cwd: '/tmp/beta' });
  });
});
