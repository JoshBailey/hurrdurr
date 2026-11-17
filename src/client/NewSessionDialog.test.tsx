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

  it('submits an optional model pattern with the new session', () => {
    const onCreate = vi.fn();
    render(
      <NewSessionDialog
        projects={projects}
        models={[
          { provider: 'openrouter', id: 'anthropic/claude-sonnet-5' },
          { provider: 'openrouter', id: 'google/gemini-pro-latest' },
        ]}
        busy={false}
        onCancel={vi.fn()}
        onCreate={onCreate}
      />,
    );

    const modelInput = screen.getByLabelText(/^Model\b/) as HTMLInputElement;
    expect(modelInput.value).toBe('');
    expect(modelInput.getAttribute('list')).toBe('pi-model-suggestions');
    expect(
      [...document.querySelectorAll('#pi-model-suggestions option')].map((option) =>
        option.getAttribute('value'),
      ),
    ).toEqual(['openrouter/anthropic/claude-sonnet-5', 'openrouter/google/gemini-pro-latest']);

    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    fireEvent.change(modelInput, { target: { value: 'sonnet' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));

    expect(onCreate).toHaveBeenCalledWith({ cwd: '/tmp/alpha', model: 'sonnet' });
  });

  it('omits the model when the field is left blank', () => {
    const onCreate = vi.fn();
    render(
      <NewSessionDialog projects={projects} busy={false} onCancel={vi.fn()} onCreate={onCreate} />,
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    fireEvent.change(screen.getByLabelText(/^Model\b/), { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));

    expect(onCreate).toHaveBeenCalledWith({ cwd: '/tmp/alpha' });
  });
});
