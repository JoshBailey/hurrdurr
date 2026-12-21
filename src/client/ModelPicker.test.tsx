// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ModelInfo } from '../shared/types';
import { ModelPicker } from './ModelPicker';

const models: ModelInfo[] = [
  { provider: 'openrouter', id: '~deepseek/deepseek-flash-latest' },
  { provider: 'openrouter', id: '~deepseek/deepseek-pro-latest' },
  { provider: 'openrouter', id: '~anthropic/claude-sonnet-latest' },
  { provider: 'openrouter', id: '~anthropic/claude-sonnet-5' },
  { provider: 'openai', id: 'gpt-test' },
];

afterEach(() => cleanup());

function Harness({ onPick }: { onPick?: (value: string) => void }) {
  const [model, setModel] = useState('');
  return (
    <ModelPicker
      models={models}
      model={model}
      onModelChange={(value) => {
        setModel(value);
        onPick?.(value);
      }}
    />
  );
}

function modelInput(): HTMLInputElement {
  return screen.getByLabelText(/^Model\b/) as HTMLInputElement;
}

describe('ModelPicker', () => {
  it('opens the catalog from the toggle and closes it again', () => {
    render(<Harness />);

    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show model suggestions' }));
    expect(screen.getAllByRole('option')).toHaveLength(5);

    fireEvent.click(screen.getByRole('button', { name: 'Hide model suggestions' }));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('filters with fuzzy multi-word search', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Show model suggestions' }));

    fireEvent.change(modelInput(), { target: { value: 'deepseek latest' } });

    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'openrouter/~deepseek/deepseek-pro-latest',
      'openrouter/~deepseek/deepseek-flash-latest',
    ]);
  });

  it('matches a compact subsequence such as sonnet5', () => {
    render(<Harness />);
    fireEvent.change(modelInput(), { target: { value: 'sonnet5' } });

    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'openrouter/~anthropic/claude-sonnet-5',
    ]);
  });

  it('selects a suggestion by click', () => {
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show model suggestions' }));
    fireEvent.change(modelInput(), { target: { value: 'deepseek latest' } });

    fireEvent.click(screen.getByText('openrouter/~deepseek/deepseek-flash-latest'));

    expect(onPick).toHaveBeenCalledWith('openrouter/~deepseek/deepseek-flash-latest');
    expect(modelInput().value).toBe('openrouter/~deepseek/deepseek-flash-latest');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('moves with the arrow keys and selects with Enter without submitting', () => {
    const onPick = vi.fn();
    render(
      <form
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <Harness onPick={onPick} />
        <button type="submit">Apply</button>
      </form>,
    );
    const input = modelInput();
    input.focus();

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')).toHaveLength(5);

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onPick).toHaveBeenCalledWith('openrouter/~deepseek/deepseek-pro-latest');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('closes the list on Escape without closing a dialog-level listener', () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    try {
      render(<Harness />);
      const input = modelInput();
      fireEvent.change(input, { target: { value: 'deep' } });
      expect(screen.getByRole('listbox')).toBeTruthy();

      fireEvent.keyDown(input, { key: 'Escape' });

      expect(screen.queryByRole('listbox')).toBeNull();
      expect(onWindowKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

  it('closes the list on Escape from the toggle button without closing a dialog-level listener', () => {
    const onWindowKey = vi.fn();
    window.addEventListener('keydown', onWindowKey);
    try {
      render(<Harness />);
      const toggle = screen.getByRole('button', { name: 'Show model suggestions' });
      fireEvent.click(toggle);
      expect(screen.getByRole('listbox')).toBeTruthy();

      fireEvent.keyDown(screen.getByRole('button', { name: 'Hide model suggestions' }), {
        key: 'Escape',
      });

      expect(screen.queryByRole('listbox')).toBeNull();
      expect(onWindowKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onWindowKey);
    }
  });

  it('explains an empty result instead of rendering a blank list', () => {
    render(<Harness />);
    fireEvent.change(modelInput(), { target: { value: 'qwen' } });

    expect(screen.getByRole('listbox')).toBeTruthy();
    expect(screen.getByText('No models match “qwen”.')).toBeTruthy();
    expect(screen.queryByRole('option')).toBeNull();
  });

  it('shows the whole catalog for a prefilled selected model until the user types', () => {
    function PrefilledHarness() {
      const [value, setValue] = useState('openrouter/openai/gpt-test');
      return <ModelPicker models={models} model={value} onModelChange={setValue} />;
    }
    render(<PrefilledHarness />);

    fireEvent.click(screen.getByRole('button', { name: 'Show model suggestions' }));
    expect(screen.getAllByRole('option')).toHaveLength(5);

    fireEvent.change(modelInput(), { target: { value: 'deepseek' } });
    expect(screen.getAllByRole('option')).toHaveLength(2);
  });

  it('leaves free text usable when the catalog is empty', () => {
    function EmptyHarness() {
      const [value, setValue] = useState('');
      return <ModelPicker models={[]} model={value} onModelChange={setValue} />;
    }
    render(<EmptyHarness />);

    expect(screen.queryByRole('button', { name: /model suggestions/i })).toBeNull();
    fireEvent.change(modelInput(), { target: { value: 'sonnet' } });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(modelInput().value).toBe('sonnet');
  });
});
