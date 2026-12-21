// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PiSettingsInfo } from '../shared/types';
import { SettingsDialog } from './SettingsDialog';

const models = [
  { provider: 'openrouter', id: '~deepseek/deepseek-flash-latest' },
  { provider: 'openrouter', id: '~anthropic/claude-sonnet-latest' },
];

afterEach(() => cleanup());

/** Expands the collapsed-by-default Subagents disclosure, as a user would. */
function openSubagents(): HTMLDetailsElement {
  const summary = screen.getByText('Subagents');
  const details = summary.closest('details') as HTMLDetailsElement | null;
  expect(details).not.toBeNull();
  if (details && !details.open) fireEvent.click(summary);
  return details!;
}

describe('SettingsDialog', () => {
  it('prefills the saved Pi defaults and saves a new model and effort', () => {
    const onSave = vi.fn();
    render(
      <SettingsDialog
        models={models}
        defaults={{ model: 'openrouter/~deepseek/deepseek-flash-latest', thinkingLevel: 'medium' }}
        busy={false}
        onCancel={vi.fn()}
        onSave={onSave}
      />,
    );

    const model = screen.getByLabelText(/^Default model/) as HTMLInputElement;
    const effort = screen.getByLabelText(/^Default effort/) as HTMLSelectElement;
    expect(model.value).toBe('openrouter/~deepseek/deepseek-flash-latest');
    expect(effort.value).toBe('medium');

    fireEvent.change(model, { target: { value: 'openrouter/~anthropic/claude-sonnet-latest' } });
    fireEvent.change(effort, { target: { value: 'high' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    expect(onSave).toHaveBeenCalledWith({
      defaultModel: 'openrouter/~anthropic/claude-sonnet-latest',
      defaultThinkingLevel: 'high',
    });
  });

  it('clears explicit defaults back to Pi defaults', () => {
    const onSave = vi.fn();
    render(
      <SettingsDialog
        models={models}
        defaults={{ model: 'openrouter/~deepseek/deepseek-flash-latest', thinkingLevel: 'low' }}
        busy={false}
        onCancel={vi.fn()}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Use Pi default' }));
    fireEvent.change(screen.getByLabelText(/^Default effort/), { target: { value: '' } });
    expect((screen.getByLabelText(/^Default model/) as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    expect(onSave).toHaveBeenCalledWith({
      defaultModel: null,
      defaultThinkingLevel: null,
    });
  });

  it('shows a loading state until defaults arrive and blocks Escape while busy', () => {
    const onCancel = vi.fn();
    const { rerender } = render(
      <SettingsDialog
        models={models}
        defaults={undefined}
        busy={false}
        onCancel={onCancel}
        onSave={vi.fn()}
      />,
    );
    expect(screen.getByRole('status').textContent).toContain('Loading');
    expect(screen.queryByRole('button', { name: 'Save settings' })).toBeNull();

    rerender(
      <SettingsDialog
        models={models}
        defaults={{ model: null, thinkingLevel: null }}
        busy
        onCancel={onCancel}
        onSave={vi.fn()}
      />,
    );
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('renders editable subagent settings alongside other read-only Pi settings', () => {
    const info: PiSettingsInfo = {
      subagents: {
        defaultModel: 'anthropic/claude-sonnet-5',
        defaultProvider: 'openrouter',
        defaultThinking: false,
        maxThinking: 'xhigh',
        disableThinking: false,
        overrides: [
          {
            agent: 'reviewer',
            model: 'anthropic/claude-sonnet-5',
            defaultProvider: 'openrouter',
            thinking: false,
            extra: [{ key: 'disabled', value: true }],
          },
        ],
        extra: [{ key: 'modelScope', value: 'all' }],
      },
      entries: [{ key: 'theme', value: 'dark' }],
    };
    render(
      <SettingsDialog
        models={models}
        defaults={{ model: null, thinkingLevel: null }}
        info={info}
        busy={false}
        onCancel={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    expect(screen.getByLabelText(/^Default model/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeTruthy();
    // Subagents start collapsed; expand them before asserting their controls.
    const summary = screen.getByText('Subagents');
    const subagentsDetails = summary.closest('details') as HTMLDetailsElement | null;
    expect(subagentsDetails).not.toBeNull();
    expect(subagentsDetails?.open).toBe(false);
    expect(openSubagents().open).toBe(true);
    expect((screen.getByLabelText(/^Subagent default model/) as HTMLInputElement).value).toBe(
      'anthropic/claude-sonnet-5',
    );
    expect((screen.getByLabelText(/^Subagent default provider/) as HTMLInputElement).value).toBe(
      'openrouter',
    );
    expect(
      (screen.getByLabelText(/^Default provider for reviewer/) as HTMLInputElement).value,
    ).toBe('openrouter');
    expect((screen.getByLabelText(/^Thinking for reviewer/) as HTMLSelectElement).value).toBe(
      'false',
    );
    expect(screen.getByText('disabled')).toBeTruthy();
    expect(screen.getByText('true')).toBeTruthy();
    expect(screen.getByText('modelScope')).toBeTruthy();
    expect(screen.getByText('"all"')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Other Pi settings (1)' })).toBeTruthy();
    expect(screen.getByText('Other Pi settings')).toBeTruthy();
    expect(screen.getByText(/Read-only from Pi/)).toBeTruthy();
  });

  it('submits defaults and a minimal subagent patch from one Save settings action', () => {
    const onSave = vi.fn();
    const info: PiSettingsInfo = {
      subagents: {
        defaultModel: 'anthropic/claude-sonnet-5',
        defaultProvider: 'openrouter',
        defaultThinking: 'high',
        maxThinking: 'xhigh',
        disableThinking: false,
        overrides: [
          {
            agent: 'reviewer',
            model: 'anthropic/claude-sonnet-5',
            defaultProvider: 'openrouter',
            thinking: 'medium',
            extra: [],
          },
        ],
        extra: [],
      },
      entries: [],
    };
    render(
      <SettingsDialog
        models={models}
        defaults={{ model: null, thinkingLevel: null }}
        info={info}
        busy={false}
        onCancel={vi.fn()}
        onSave={onSave}
      />,
    );

    openSubagents();
    fireEvent.change(screen.getByLabelText(/^Default effort/), { target: { value: 'high' } });
    fireEvent.change(screen.getByLabelText(/^Subagent default provider/), {
      target: { value: 'anthropic' },
    });
    fireEvent.change(screen.getByLabelText(/^Thinking for reviewer/), {
      target: { value: 'low' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({
      defaultModel: null,
      defaultThinkingLevel: 'high',
      subagents: {
        defaultProvider: 'anthropic',
        overrides: [{ agent: 'reviewer', thinking: 'low' }],
      },
    });
  });

  it('omits the subagents field when no subagent settings changed', () => {
    const onSave = vi.fn();
    const info: PiSettingsInfo = {
      subagents: {
        defaultModel: 'anthropic/claude-sonnet-5',
        defaultProvider: 'openrouter',
        defaultThinking: 'high',
        maxThinking: 'xhigh',
        disableThinking: false,
        overrides: [
          {
            agent: 'reviewer',
            model: 'anthropic/claude-sonnet-5',
            defaultProvider: 'openrouter',
            thinking: false,
            extra: [{ key: 'disabled', value: true }],
          },
        ],
        extra: [{ key: 'modelScope', value: 'all' }],
      },
      entries: [],
    };
    render(
      <SettingsDialog
        models={models}
        defaults={{ model: null, thinkingLevel: null }}
        info={info}
        busy={false}
        onCancel={vi.fn()}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    expect(onSave).toHaveBeenCalledWith({
      defaultModel: null,
      defaultThinkingLevel: null,
    });
  });

  it('shows empty subagent controls when info has no subagents block', () => {
    const onSave = vi.fn();
    render(
      <SettingsDialog
        models={models}
        defaults={{ model: null, thinkingLevel: null }}
        info={{ entries: [] }}
        busy={false}
        onCancel={vi.fn()}
        onSave={onSave}
      />,
    );

    openSubagents();
    expect(screen.getByLabelText(/^Subagent default model/)).toBeTruthy();
    expect(screen.getByText('No agent overrides configured.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add override' })).toBeTruthy();
    expect(screen.queryByText(/Other Pi settings \(/)).toBeNull();
  });

  it('hides the subagent editor and other settings when info is absent', () => {
    render(
      <SettingsDialog
        models={models}
        defaults={{ model: null, thinkingLevel: null }}
        info={undefined}
        busy={false}
        onCancel={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    expect(screen.getByLabelText(/^Default model/)).toBeTruthy();
    expect(screen.queryByText('Subagents')).toBeNull();
    expect(screen.queryByText(/Other Pi settings/)).toBeNull();
    expect(screen.queryByText(/Read-only from Pi/)).toBeNull();
  });
});
