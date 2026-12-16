// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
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
    expect(modelInput.getAttribute('role')).toBe('combobox');
    fireEvent.click(screen.getByRole('button', { name: 'Show model suggestions' }));
    expect(
      within(screen.getByRole('listbox'))
        .getAllByRole('option')
        .map((option) => option.textContent),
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

  it('highlights the project field until a project is selected', () => {
    render(
      <NewSessionDialog projects={projects} busy={false} onCancel={vi.fn()} onCreate={vi.fn()} />,
    );

    const projectSelect = screen.getByRole('combobox', { name: 'Project' });
    expect(projectSelect.className).toContain('field-highlight');

    fireEvent.change(projectSelect, { target: { value: '/tmp/alpha' } });
    expect(projectSelect.className).not.toContain('field-highlight');
  });

  it('shows the configured default model as the override placeholder', () => {
    render(
      <NewSessionDialog
        projects={projects}
        defaultModel="openrouter/~deepseek/deepseek-flash-latest"
        busy={false}
        onCancel={vi.fn()}
        onCreate={vi.fn()}
      />,
    );

    expect((screen.getByLabelText(/^Model\b/) as HTMLInputElement).placeholder).toBe(
      'Pi default: openrouter/~deepseek/deepseek-flash-latest',
    );
  });

  it('keeps the model override collapsed under advanced options', () => {
    render(
      <NewSessionDialog projects={projects} busy={false} onCancel={vi.fn()} onCreate={vi.fn()} />,
    );

    const advanced = screen.getByText('Advanced options').closest('details') as HTMLDetailsElement;
    expect(advanced.open).toBe(false);
    expect(advanced.contains(screen.getByLabelText(/^Model\b/))).toBe(true);
  });

  it('moves to the next field on Enter instead of submitting', () => {
    const onCreate = vi.fn();
    render(
      <NewSessionDialog projects={projects} busy={false} onCancel={vi.fn()} onCreate={onCreate} />,
    );

    const projectSelect = screen.getByRole('combobox', { name: 'Project' });
    fireEvent.change(projectSelect, { target: { value: '/tmp/alpha' } });
    projectSelect.focus();

    fireEvent.keyDown(projectSelect, { key: 'Enter' });
    expect(document.activeElement).toBe(screen.getByLabelText(/^Display name/));
    expect(onCreate).not.toHaveBeenCalled();

    const initialPrompt = screen.getByLabelText(/^Initial prompt/);
    expect(document.activeElement).not.toBe(initialPrompt);
    fireEvent.keyDown(screen.getByLabelText(/^Display name/), { key: 'Enter' });
    expect(document.activeElement).toBe(initialPrompt);
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('leaves Enter in the prompt textarea alone', () => {
    const onCreate = vi.fn();
    render(
      <NewSessionDialog projects={projects} busy={false} onCancel={vi.fn()} onCreate={onCreate} />,
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    fireEvent.keyDown(screen.getByLabelText(/^Initial prompt/), { key: 'Enter' });

    expect(onCreate).not.toHaveBeenCalled();
  });

  it('creates a repository and selects it as the session project', async () => {
    const onCreateRepository = vi.fn().mockResolvedValue({
      name: 'gamma',
      path: '/tmp/gamma',
    });
    function Harness() {
      const [availableProjects, setAvailableProjects] = useState(projects);
      return (
        <NewSessionDialog
          projects={availableProjects}
          busy={false}
          onCancel={vi.fn()}
          onCreate={vi.fn()}
          onCreateRepository={async (input) => {
            const project = await onCreateRepository(input);
            setAvailableProjects((current) => [...current, project]);
            return project;
          }}
        />
      );
    }
    render(<Harness />);

    fireEvent.click(screen.getByRole('button', { name: 'New repository' }));
    fireEvent.change(screen.getByLabelText('Repository name'), {
      target: { value: 'gamma' },
    });
    fireEvent.change(screen.getByLabelText('Visibility'), { target: { value: 'public' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create repository' }));

    await waitFor(() =>
      expect(onCreateRepository).toHaveBeenCalledWith({ name: 'gamma', visibility: 'public' }),
    );
    const projectSelect = screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement;
    expect(projectSelect.value).toBe('/tmp/gamma');
    expect(screen.queryByLabelText('Repository name')).toBeNull();
  });

  it('keeps the repository form open when creation fails', async () => {
    const onCreateRepository = vi.fn().mockRejectedValue(new Error('GitHub failed.'));
    render(
      <NewSessionDialog
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCreate={vi.fn()}
        onCreateRepository={onCreateRepository}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'New repository' }));
    fireEvent.change(screen.getByLabelText('Repository name'), {
      target: { value: 'gamma' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create repository' }));

    await waitFor(() => expect(onCreateRepository).toHaveBeenCalled());
    expect((screen.getByLabelText('Repository name') as HTMLInputElement).value).toBe('gamma');
    expect(screen.getByRole('button', { name: 'Create repository' })).toBeTruthy();
  });
});
