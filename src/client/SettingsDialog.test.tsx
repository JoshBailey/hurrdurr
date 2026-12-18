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

  it('renders read-only Pi info alongside the editable form', () => {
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
    expect(screen.getByRole('heading', { name: 'Subagents' })).toBeTruthy();
    expect(screen.getByText('reviewer')).toBeTruthy();
    expect(screen.getAllByText('off')).toHaveLength(2);
    expect(screen.getByText('Other Pi settings (1)')).toBeTruthy();
    expect(screen.getByText(/Read-only from Pi/)).toBeTruthy();
  });

  it('hides the read-only section when info is absent', () => {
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
    expect(screen.queryByRole('heading', { name: 'Subagents' })).toBeNull();
    expect(screen.queryByText(/Other Pi settings/)).toBeNull();
    expect(screen.queryByText(/Read-only from Pi/)).toBeNull();
  });
});
