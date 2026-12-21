// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ModelInfo, PiSubagentSettings } from '../shared/types';
import { SubagentSettingsEditor } from './SubagentSettingsEditor';

const models: ModelInfo[] = [
  { provider: 'openrouter', id: '~deepseek/deepseek-flash-latest' },
  { provider: 'openrouter', id: '~anthropic/claude-sonnet-latest' },
];

const baseSubagents: PiSubagentSettings = {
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
      thinking: 'high',
      extra: [],
    },
  ],
  extra: [],
};

function renderEditor(
  subagents: PiSubagentSettings = baseSubagents,
  editorModels: ModelInfo[] = models,
) {
  const onPatchChange = vi.fn();
  render(
    <SubagentSettingsEditor
      subagents={subagents}
      models={editorModels}
      busy={false}
      onPatchChange={onPatchChange}
    />,
  );
  // The editor starts collapsed; expand it the way a user would before interacting.
  const summary = screen.getByText('Subagents');
  const details = summary.closest('details') as HTMLDetailsElement | null;
  if (details && !details.open) fireEvent.click(summary);
  return { onPatchChange };
}

afterEach(() => cleanup());

describe('SubagentSettingsEditor', () => {
  it('is collapsed by default until its summary is opened', () => {
    render(
      <SubagentSettingsEditor
        subagents={baseSubagents}
        models={models}
        busy={false}
        onPatchChange={vi.fn()}
      />,
    );

    const summary = screen.getByText('Subagents');
    const details = summary.closest('details') as HTMLDetailsElement | null;
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);

    fireEvent.click(summary);
    expect(details?.open).toBe(true);
    expect(screen.getByLabelText(/^Subagent default model/)).toBeTruthy();
  });

  it('prefills defaults and overrides, shows extras read-only, and hides redacted values', () => {
    const { onPatchChange } = renderEditor({
      defaultModel: 'anthropic/claude-sonnet-5',
      defaultProvider: 'openrouter',
      defaultThinking: 'high',
      maxThinking: 'xhigh',
      disableThinking: false,
      extra: [
        { key: 'modelScope', value: 'all' },
        { key: 'commandSource', value: '[redacted]' },
      ],
      overrides: [
        {
          agent: 'architect',
          model: 'z-ai/glm-latest',
          defaultProvider: 'openrouter',
          thinking: 'medium',
          extra: [],
        },
        {
          agent: 'reviewer',
          model: '[redacted]',
          defaultProvider: '[redacted]',
          thinking: '[redacted]',
          extra: [
            { key: 'disabled', value: true },
            { key: 'tools', value: ['read', 'bash'] },
            { key: 'apiKey', value: '[redacted]' },
          ],
        },
      ],
    });

    expect((screen.getByLabelText(/^Subagent default model/) as HTMLInputElement).value).toBe(
      'anthropic/claude-sonnet-5',
    );
    expect((screen.getByLabelText(/^Subagent default provider/) as HTMLInputElement).value).toBe(
      'openrouter',
    );
    expect((screen.getByLabelText(/^Subagent default thinking/) as HTMLSelectElement).value).toBe(
      'high',
    );
    expect((screen.getByLabelText(/^Max thinking/) as HTMLSelectElement).value).toBe('xhigh');
    expect((screen.getByLabelText('Disable thinking') as HTMLInputElement).checked).toBe(false);

    expect((screen.getByLabelText(/^Model for architect/) as HTMLInputElement).value).toBe(
      'z-ai/glm-latest',
    );
    expect(
      (screen.getByLabelText(/^Default provider for architect/) as HTMLInputElement).value,
    ).toBe('openrouter');
    expect((screen.getByLabelText(/^Thinking for architect/) as HTMLSelectElement).value).toBe(
      'medium',
    );

    expect(screen.getAllByText('Configured in Pi terminal (hidden)')).toHaveLength(3);
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('[redacted]');
    expect(text).not.toContain('apiKey');
    expect(text).not.toContain('commandSource');
    expect(screen.getByText('modelScope')).toBeTruthy();
    expect(screen.getByText('"all"')).toBeTruthy();
    expect(screen.getByText('disabled')).toBeTruthy();
    expect(screen.getByText('true')).toBeTruthy();
    expect(screen.getByText('tools')).toBeTruthy();
    expect(screen.getByText('["read","bash"]')).toBeTruthy();
    expect(screen.getByText(/Extra fields are read-only and preserved/)).toBeTruthy();
    expect(screen.getByText(/Read-only and preserved when saving/)).toBeTruthy();
    expect(onPatchChange).toHaveBeenLastCalledWith(undefined);
  });

  it('edits and clears subagent defaults with minimal patch fields', () => {
    const { onPatchChange } = renderEditor();
    expect(onPatchChange).toHaveBeenLastCalledWith(undefined);

    fireEvent.change(screen.getByLabelText(/^Subagent default model/), {
      target: { value: 'openrouter/~anthropic/claude-sonnet-latest' },
    });
    expect(onPatchChange).toHaveBeenLastCalledWith({
      defaultModel: 'openrouter/~anthropic/claude-sonnet-latest',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Use fallback' }));
    expect((screen.getByLabelText(/^Subagent default model/) as HTMLInputElement).value).toBe('');
    expect(onPatchChange).toHaveBeenLastCalledWith({ defaultModel: null });

    fireEvent.change(screen.getByLabelText(/^Subagent default provider/), {
      target: { value: '' },
    });
    fireEvent.change(screen.getByLabelText(/^Subagent default thinking/), {
      target: { value: '' },
    });
    fireEvent.change(screen.getByLabelText(/^Max thinking/), { target: { value: '' } });
    fireEvent.click(screen.getByLabelText('Disable thinking'));

    expect(onPatchChange).toHaveBeenLastCalledWith({
      defaultModel: null,
      defaultProvider: null,
      defaultThinking: null,
      maxThinking: null,
      disableThinking: true,
    });
  });

  it('selects a subagent default model from the Pi catalog picker', () => {
    const { onPatchChange } = renderEditor({
      ...baseSubagents,
      defaultModel: 'openrouter/~deepseek/deepseek-flash-latest',
      overrides: [],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Show model suggestions' }));
    fireEvent.click(
      screen.getByRole('option', { name: 'openrouter/~anthropic/claude-sonnet-latest' }),
    );

    expect((screen.getByLabelText(/^Subagent default model/) as HTMLInputElement).value).toBe(
      'openrouter/~anthropic/claude-sonnet-latest',
    );
    expect(onPatchChange).toHaveBeenLastCalledWith({
      defaultModel: 'openrouter/~anthropic/claude-sonnet-latest',
    });
  });

  it('edits override fields and distinguishes unset thinking from explicit false', () => {
    const { onPatchChange } = renderEditor();

    const thinking = screen.getByLabelText(/^Thinking for reviewer/) as HTMLSelectElement;
    const values = Array.from(thinking.options).map((option) => option.value);
    expect(values).toContain('');
    expect(values).toContain('false');
    expect(values).toContain('off');
    expect(values.filter((value) => value === 'false')).toHaveLength(1);
    expect(values.filter((value) => value === '')).toHaveLength(1);

    fireEvent.change(thinking, { target: { value: 'false' } });
    expect(onPatchChange).toHaveBeenLastCalledWith({
      overrides: [{ agent: 'reviewer', thinking: false }],
    });

    fireEvent.change(thinking, { target: { value: '' } });
    expect(onPatchChange).toHaveBeenLastCalledWith({
      overrides: [{ agent: 'reviewer', thinking: null }],
    });

    fireEvent.change(screen.getByLabelText(/^Model for reviewer/), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText(/^Default provider for reviewer/), {
      target: { value: '' },
    });

    expect(onPatchChange).toHaveBeenLastCalledWith({
      overrides: [{ agent: 'reviewer', model: null, defaultProvider: null, thinking: null }],
    });
  });

  it('selects an override model from the catalog picker', () => {
    const { onPatchChange } = renderEditor();
    const modelField = screen
      .getByLabelText(/^Model for reviewer/)
      .closest('.model-field') as HTMLElement;

    fireEvent.click(within(modelField).getByRole('button', { name: 'Show model suggestions' }));
    fireEvent.click(
      within(modelField).getByRole('option', {
        name: 'openrouter/~deepseek/deepseek-flash-latest',
      }),
    );

    expect((screen.getByLabelText(/^Model for reviewer/) as HTMLInputElement).value).toBe(
      'openrouter/~deepseek/deepseek-flash-latest',
    );
    expect(onPatchChange).toHaveBeenLastCalledWith({
      overrides: [{ agent: 'reviewer', model: 'openrouter/~deepseek/deepseek-flash-latest' }],
    });
  });

  it('validates new overrides and appends them in draft order', () => {
    const { onPatchChange } = renderEditor();

    fireEvent.click(screen.getByRole('button', { name: 'Add override' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add override' }));
    expect(screen.getByRole('alert').textContent).toContain('Enter an agent name.');

    fireEvent.change(screen.getByLabelText(/^Agent name/), { target: { value: 'bad name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add override' }));
    expect(screen.getByRole('alert').textContent).toContain('Agent names must be');

    fireEvent.change(screen.getByLabelText(/^Agent name/), { target: { value: 'reviewer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add override' }));
    expect(screen.getByRole('alert').textContent).toContain('already exists');

    fireEvent.change(screen.getByLabelText(/^Agent name/), { target: { value: 'architect' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add override' }));
    expect(screen.getByRole('alert').textContent).toContain('Set a model, provider, or thinking');

    fireEvent.change(screen.getByLabelText(/^New override model/), {
      target: { value: 'openrouter/~anthropic/claude-sonnet-latest' },
    });
    fireEvent.change(screen.getByLabelText(/^New override default provider/), {
      target: { value: 'openrouter' },
    });
    fireEvent.change(screen.getByLabelText(/^New override thinking/), {
      target: { value: 'false' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add override' }));

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText(/^Thinking for architect/)).toBeTruthy();
    expect(onPatchChange).toHaveBeenLastCalledWith({
      overrides: [
        {
          agent: 'architect',
          model: 'openrouter/~anthropic/claude-sonnet-latest',
          defaultProvider: 'openrouter',
          thinking: false,
        },
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Add override' }));
    fireEvent.change(screen.getByLabelText(/^Agent name/), { target: { value: 'scribe' } });
    fireEvent.change(screen.getByLabelText(/^New override thinking/), {
      target: { value: 'low' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add override' }));

    expect(onPatchChange).toHaveBeenLastCalledWith({
      overrides: [
        {
          agent: 'architect',
          model: 'openrouter/~anthropic/claude-sonnet-latest',
          defaultProvider: 'openrouter',
          thinking: false,
        },
        { agent: 'scribe', thinking: 'low' },
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove override for scribe' }));
    expect(onPatchChange).toHaveBeenLastCalledWith({
      overrides: [
        {
          agent: 'architect',
          model: 'openrouter/~anthropic/claude-sonnet-latest',
          defaultProvider: 'openrouter',
          thinking: false,
        },
      ],
    });
  });

  it('requires confirmation before removing an override with extras and stages removals', () => {
    const { onPatchChange } = renderEditor({
      ...baseSubagents,
      overrides: [
        {
          agent: 'architect',
          model: 'z-ai/glm-latest',
          defaultProvider: 'openrouter',
          thinking: 'medium',
          extra: [],
        },
        {
          agent: 'reviewer',
          model: 'anthropic/claude-sonnet-5',
          defaultProvider: 'openrouter',
          thinking: 'high',
          extra: [{ key: 'disabled', value: true }],
        },
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove override for reviewer' }));
    expect(screen.getByRole('group', { name: 'Confirm removal of reviewer' })).toBeTruthy();
    expect(onPatchChange).toHaveBeenLastCalledWith(undefined);

    fireEvent.click(
      within(screen.getByRole('group', { name: 'Confirm removal of reviewer' })).getByRole(
        'button',
        { name: 'Cancel' },
      ),
    );
    expect(screen.queryByRole('group', { name: 'Confirm removal of reviewer' })).toBeNull();
    expect(onPatchChange).toHaveBeenLastCalledWith(undefined);

    fireEvent.click(screen.getByRole('button', { name: 'Remove override for reviewer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm remove override for reviewer' }));
    expect(screen.getByText('Will be removed when you save.')).toBeTruthy();
    expect(onPatchChange).toHaveBeenLastCalledWith({
      overrides: [{ agent: 'reviewer', remove: true }],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Undo remove for reviewer' }));
    expect(onPatchChange).toHaveBeenLastCalledWith(undefined);

    fireEvent.click(screen.getByRole('button', { name: 'Remove override for architect' }));
    expect(screen.queryByRole('group', { name: 'Confirm removal of architect' })).toBeNull();
    expect(onPatchChange).toHaveBeenLastCalledWith({
      overrides: [{ agent: 'architect', remove: true }],
    });
  });

  it('never sends redacted values unchanged and patches only the visible field', () => {
    const { onPatchChange } = renderEditor({
      defaultModel: '[redacted]',
      defaultProvider: 'openrouter',
      defaultThinking: '[redacted]',
      maxThinking: '[redacted]',
      disableThinking: false,
      extra: [],
      overrides: [
        {
          agent: 'reviewer',
          model: '[redacted]',
          defaultProvider: 'openrouter',
          thinking: 'low',
          extra: [{ key: 'apiKey', value: '[redacted]' }],
        },
      ],
    });

    expect(document.body.textContent ?? '').not.toContain('[redacted]');
    expect(screen.getByRole('group', { name: 'Subagent default model' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Subagent default thinking' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Max thinking' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Model for reviewer' })).toBeTruthy();
    expect(screen.getAllByText('Configured in Pi terminal (hidden)')).toHaveLength(5);

    fireEvent.change(screen.getByLabelText(/^Subagent default provider/), {
      target: { value: 'anthropic' },
    });
    fireEvent.change(screen.getByLabelText(/^Thinking for reviewer/), {
      target: { value: 'high' },
    });

    expect(onPatchChange).toHaveBeenLastCalledWith({
      defaultProvider: 'anthropic',
      overrides: [{ agent: 'reviewer', thinking: 'high' }],
    });
  });

  it('shows an empty overrides message when none are configured', () => {
    renderEditor({ ...baseSubagents, overrides: [] });
    expect(screen.getByText('No agent overrides configured.')).toBeTruthy();
  });
});
