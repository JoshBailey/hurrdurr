// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionCommandInfo } from '../shared/types';
import { NewSessionDialog } from './NewSessionDialog';

const projects = [
  { name: 'Alpha', path: '/tmp/alpha' },
  { name: 'Beta', path: '/tmp/beta' },
];

const commandCatalog: SessionCommandInfo[] = [
  {
    name: 'name',
    description: 'Set the session display name',
    argumentHint: '<name>',
    source: 'builtin',
    policy: 'run',
  },
  {
    name: 'model',
    description: 'Select a model by its exact provider/id',
    argumentHint: '<provider/model>',
    source: 'builtin',
    policy: 'run',
  },
  {
    name: 'thinking',
    description: 'Set the reasoning effort level',
    argumentHint: '<level>',
    source: 'builtin',
    policy: 'run',
  },
  {
    name: 'compact',
    description: 'Compact the session context into a summary',
    argumentHint: '[instructions]',
    source: 'builtin',
    policy: 'confirm',
    confirmation: 'Pi replaces the active model context with a summary.',
  },
  {
    name: 'quit',
    description: 'Quit Pi',
    source: 'builtin',
    policy: 'unavailable',
    reason: 'Use End Session in Hurrdurr so the pane is closed cleanly.',
  },
  {
    name: 'review',
    description: 'Review staged changes',
    argumentHint: '[focus]',
    source: 'prompt',
    policy: 'run',
  },
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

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

describe('NewSessionDialog commands', () => {
  it('loads the selected project catalog and opens the shared palette with /', async () => {
    const loadCommands = vi.fn().mockResolvedValue({ commands: commandCatalog });
    render(
      <NewSessionDialog
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCreate={vi.fn()}
        loadCommands={loadCommands}
      />,
    );

    expect(loadCommands).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    await waitFor(() => expect(loadCommands).toHaveBeenCalledWith('/tmp/alpha'));

    const prompt = screen.getByLabelText(/^Initial prompt/);
    fireEvent.change(prompt, { target: { value: '/' } });
    expect(screen.getByRole('listbox', { name: 'Pi commands' })).toBeTruthy();
    expect(await screen.findByText('/model')).toBeTruthy();
    expect(screen.getByText('<provider/model>')).toBeTruthy();
    expect(screen.getByText('Select a model by its exact provider/id')).toBeTruthy();
    expect(screen.getByText('Template')).toBeTruthy();
    expect(screen.getByText('Confirm')).toBeTruthy();
    expect(screen.getByText('Terminal only')).toBeTruthy();
    expect(screen.getByRole('option', { name: /\/model/ }).closest('label')).toBeNull();

    fireEvent.change(prompt, { target: { value: '/mo' } });
    expect(screen.getByRole('option', { name: /\/model/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /\/name/ })).toBeNull();

    fireEvent.change(prompt, { target: { value: '/q' } });
    expect(
      screen.getByText('Use End Session in Hurrdurr so the pane is closed cleanly.'),
    ).toBeTruthy();
  });

  it('completes commands with Arrow keys, Tab, Enter, and pointer selection', async () => {
    const loadCommands = vi.fn().mockResolvedValue({ commands: commandCatalog });
    render(
      <NewSessionDialog
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCreate={vi.fn()}
        loadCommands={loadCommands}
      />,
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    await waitFor(() => expect(loadCommands).toHaveBeenCalledWith('/tmp/alpha'));
    const prompt = screen.getByLabelText(/^Initial prompt/) as HTMLTextAreaElement;

    fireEvent.change(prompt, { target: { value: '/' } });
    await screen.findByText('/model');
    fireEvent.keyDown(prompt, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: /\/model/ }).getAttribute('data-active')).toBe(
      'true',
    );
    fireEvent.keyDown(prompt, { key: 'Enter' });
    expect(prompt.value).toBe('/model ');

    fireEvent.change(prompt, { target: { value: '/' } });
    await screen.findByText('/model');
    fireEvent.keyDown(prompt, { key: 'ArrowUp' });
    expect(screen.getByRole('option', { name: /\/review/ }).getAttribute('data-active')).toBe(
      'true',
    );
    fireEvent.keyDown(prompt, { key: 'Tab' });
    expect(prompt.value).toBe('/review ');

    fireEvent.change(prompt, { target: { value: '/thi' } });
    await screen.findByText('/thinking');
    fireEvent.click(screen.getByRole('option', { name: /\/thinking/ }));
    expect(prompt.value).toBe('/thinking ');
  });

  it('dismisses only the palette on Escape and leaves Enter in the textarea alone', async () => {
    const loadCommands = vi.fn().mockResolvedValue({ commands: commandCatalog });
    const onCancel = vi.fn();
    const onCreate = vi.fn();
    render(
      <NewSessionDialog
        projects={projects}
        busy={false}
        onCancel={onCancel}
        onCreate={onCreate}
        loadCommands={loadCommands}
      />,
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    await waitFor(() => expect(loadCommands).toHaveBeenCalledWith('/tmp/alpha'));
    const prompt = screen.getByLabelText(/^Initial prompt/);
    fireEvent.change(prompt, { target: { value: '/' } });
    await screen.findByText('/model');

    fireEvent.keyDown(prompt, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Pi commands' })).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'New Pi session' })).toBeTruthy();

    fireEvent.keyDown(prompt, { key: 'Enter' });
    expect(onCreate).not.toHaveBeenCalled();

    fireEvent.keyDown(prompt, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('refreshes commands on project change and ignores stale responses', async () => {
    const alpha = deferred<{ commands: SessionCommandInfo[] }>();
    const beta = deferred<{ commands: SessionCommandInfo[] }>();
    const loadCommands = vi.fn((path: string) =>
      path === '/tmp/alpha' ? alpha.promise : beta.promise,
    );
    render(
      <NewSessionDialog
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCreate={vi.fn()}
        loadCommands={loadCommands}
      />,
    );

    const projectSelect = screen.getByRole('combobox', { name: 'Project' });
    fireEvent.change(projectSelect, { target: { value: '/tmp/alpha' } });
    expect(loadCommands).toHaveBeenCalledWith('/tmp/alpha');
    const prompt = screen.getByLabelText(/^Initial prompt/);
    fireEvent.change(prompt, { target: { value: '/' } });
    expect(await screen.findByText('Loading commands…')).toBeTruthy();

    fireEvent.change(projectSelect, { target: { value: '/tmp/beta' } });
    expect(loadCommands).toHaveBeenCalledWith('/tmp/beta');
    await act(async () => {
      beta.resolve({
        commands: [
          {
            name: 'beta',
            description: 'Beta command',
            source: 'builtin',
            policy: 'run',
          },
        ],
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText('/beta')).toBeTruthy());

    await act(async () => {
      alpha.resolve({
        commands: [
          {
            name: 'alpha',
            description: 'Alpha command',
            source: 'builtin',
            policy: 'run',
          },
        ],
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByText('/alpha')).toBeNull());
    expect(screen.getByText('/beta')).toBeTruthy();

    fireEvent.change(projectSelect, { target: { value: '' } });
    expect(screen.queryByRole('listbox', { name: 'Pi commands' })).toBeNull();
  });

  it('explains loading and empty command states in the palette', async () => {
    const pending = deferred<{ commands: SessionCommandInfo[] }>();
    const onCancel = vi.fn();
    const { unmount } = render(
      <NewSessionDialog
        projects={projects}
        busy={false}
        onCancel={onCancel}
        onCreate={vi.fn()}
        loadCommands={() => pending.promise}
      />,
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    const prompt = screen.getByLabelText(/^Initial prompt/);
    fireEvent.change(prompt, { target: { value: '/' } });
    expect(await screen.findByText('Loading commands…')).toBeTruthy();
    fireEvent.keyDown(prompt, { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Pi commands' })).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    await act(async () => {
      pending.resolve({ commands: [] });
      await Promise.resolve();
    });
    unmount();

    const loadCommands = vi.fn().mockResolvedValue({ commands: [] });
    render(
      <NewSessionDialog
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCreate={vi.fn()}
        loadCommands={loadCommands}
      />,
    );
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    await waitFor(() => expect(loadCommands).toHaveBeenCalledWith('/tmp/alpha'));
    fireEvent.change(screen.getByLabelText(/^Initial prompt/), { target: { value: '/' } });
    expect(await screen.findByText('No Pi commands are available for this project.')).toBeTruthy();
  });

  it('shows catalog load errors in the palette and blocks slash submission', async () => {
    const loadCommands = vi.fn().mockRejectedValue(new Error('Catalog offline'));
    const onCreate = vi.fn();
    render(
      <NewSessionDialog
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCreate={onCreate}
        loadCommands={loadCommands}
      />,
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    await waitFor(() => expect(loadCommands).toHaveBeenCalledWith('/tmp/alpha'));
    const prompt = screen.getByLabelText(/^Initial prompt/);
    fireEvent.change(prompt, { target: { value: '/' } });
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Commands could not be loaded: Catalog offline',
    );

    fireEvent.change(prompt, { target: { value: '/model sonnet' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
    expect(screen.getByRole('alert').textContent).toContain('Commands could not be loaded');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('blocks shell, unknown, unavailable, and still-loading commands without creating', async () => {
    const loadCommands = vi.fn().mockResolvedValue({ commands: commandCatalog });
    const onCreate = vi.fn();
    render(
      <NewSessionDialog
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCreate={onCreate}
        loadCommands={loadCommands}
      />,
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    await waitFor(() => expect(loadCommands).toHaveBeenCalledWith('/tmp/alpha'));
    const prompt = screen.getByLabelText(/^Initial prompt/);
    const start = screen.getByRole('button', { name: 'Start session' });

    fireEvent.change(prompt, { target: { value: '!ls' } });
    fireEvent.click(start);
    expect(screen.getByRole('alert').textContent).toContain(
      "Shell commands (! and !!) are only available in Pi's terminal",
    );

    fireEvent.change(prompt, { target: { value: '/mystery now' } });
    fireEvent.click(start);
    expect(screen.getByRole('alert').textContent).toContain(
      '/mystery is not available in Hurrdurr',
    );

    fireEvent.change(prompt, { target: { value: '/quit' } });
    fireEvent.click(start);
    expect(screen.getByRole('alert').textContent).toContain('Use End Session in Hurrdurr');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('refuses to submit a slash command while the catalog is still loading', async () => {
    const pending = deferred<{ commands: SessionCommandInfo[] }>();
    const onCreate = vi.fn();
    render(
      <NewSessionDialog
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCreate={onCreate}
        loadCommands={() => pending.promise}
      />,
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    fireEvent.change(screen.getByLabelText(/^Initial prompt/), {
      target: { value: '/model sonnet' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
    expect(screen.getByRole('alert').textContent).toContain('Commands are still loading');
    expect(onCreate).not.toHaveBeenCalled();
    await act(async () => {
      pending.resolve({ commands: commandCatalog });
      await Promise.resolve();
    });
  });

  it('submits a run-policy command as structured initialCommand with optional fields', async () => {
    const loadCommands = vi.fn().mockResolvedValue({ commands: commandCatalog });
    const onCreate = vi.fn();
    render(
      <NewSessionDialog
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCreate={onCreate}
        loadCommands={loadCommands}
      />,
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    await waitFor(() => expect(loadCommands).toHaveBeenCalledWith('/tmp/alpha'));
    fireEvent.change(screen.getByLabelText(/^Display name/), { target: { value: '  Worker  ' } });
    fireEvent.change(screen.getByLabelText(/^Model\b/), { target: { value: 'sonnet' } });
    fireEvent.change(screen.getByLabelText(/^Initial prompt/), {
      target: { value: '/thinking high' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));

    expect(onCreate).toHaveBeenCalledWith({
      cwd: '/tmp/alpha',
      name: 'Worker',
      model: 'sonnet',
      initialCommand: { name: 'thinking', argument: 'high' },
    });
    expect(onCreate.mock.calls[0]?.[0]).not.toHaveProperty('initialPrompt');
  });

  it('confirms confirm-policy commands before sending confirm: true', async () => {
    const loadCommands = vi.fn().mockResolvedValue({ commands: commandCatalog });
    const onCreate = vi.fn();
    const onCancel = vi.fn();
    render(
      <NewSessionDialog
        projects={projects}
        busy={false}
        onCancel={onCancel}
        onCreate={onCreate}
        loadCommands={loadCommands}
      />,
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    await waitFor(() => expect(loadCommands).toHaveBeenCalledWith('/tmp/alpha'));
    fireEvent.change(screen.getByLabelText(/^Initial prompt/), {
      target: { value: '/compact focus' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
    expect(onCreate).not.toHaveBeenCalled();

    const dialog = await screen.findByRole('dialog', { name: 'Run /compact?' });
    expect(
      within(dialog).getByText('Pi replaces the active model context with a summary.'),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Run /compact?' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'New Pi session' })).toBeTruthy();
    expect(onCancel).not.toHaveBeenCalled();
    expect(onCreate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
    const escapeDialog = await screen.findByRole('dialog', { name: 'Run /compact?' });
    fireEvent.keyDown(escapeDialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Run /compact?' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'New Pi session' })).toBeTruthy();
    expect(onCancel).not.toHaveBeenCalled();
    expect(onCreate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));
    const confirmDialog = await screen.findByRole('dialog', { name: 'Run /compact?' });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Run /compact' }));
    expect(onCreate).toHaveBeenCalledWith({
      cwd: '/tmp/alpha',
      initialCommand: { name: 'compact', argument: 'focus', confirm: true },
    });
    expect(onCreate.mock.calls[0]?.[0]).not.toHaveProperty('initialPrompt');
  });

  it('submits plain initial prompts with optional fields and no command', async () => {
    const loadCommands = vi.fn().mockResolvedValue({ commands: commandCatalog });
    const onCreate = vi.fn();
    render(
      <NewSessionDialog
        projects={projects}
        busy={false}
        onCancel={vi.fn()}
        onCreate={onCreate}
        loadCommands={loadCommands}
      />,
    );

    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), {
      target: { value: '/tmp/alpha' },
    });
    await waitFor(() => expect(loadCommands).toHaveBeenCalledWith('/tmp/alpha'));
    fireEvent.change(screen.getByLabelText(/^Display name/), { target: { value: '  Notes  ' } });
    fireEvent.change(screen.getByLabelText(/^Model\b/), { target: { value: 'sonnet' } });
    fireEvent.change(screen.getByLabelText(/^Initial prompt/), {
      target: { value: '  Fix the failing tests  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Start session' }));

    expect(onCreate).toHaveBeenCalledWith({
      cwd: '/tmp/alpha',
      name: 'Notes',
      model: 'sonnet',
      initialPrompt: 'Fix the failing tests',
    });
    expect(onCreate.mock.calls[0]?.[0]).not.toHaveProperty('initialCommand');
  });
});
