// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_ATTACHMENT_BYTES } from '../shared/attachments';
import type { SessionCommandInfo } from '../shared/types';
import { PromptComposer } from './PromptComposer';

function props(onSubmit = vi.fn().mockResolvedValue(true)) {
  return {
    status: 'idle' as const,
    draft: '',
    canPrompt: true,
    busy: false,
    onDraftChange: vi.fn(),
    onSubmit,
    onStop: vi.fn().mockResolvedValue(true),
  };
}

function fileInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('Missing file input');
  return input;
}

afterEach(() => cleanup());

describe('PromptComposer controls', () => {
  it('stops a working turn without requiring draft content', async () => {
    const viewProps = { ...props(), status: 'working' as const, canPrompt: false };
    render(<PromptComposer {...viewProps} />);

    const stop = screen.getByRole('button', { name: 'Stop current turn' });
    expect((stop as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(stop);

    await waitFor(() => expect(viewProps.onStop).toHaveBeenCalledOnce());
    expect(viewProps.onSubmit).not.toHaveBeenCalled();
  });

  it('grows the textarea to fit the draft content', () => {
    const viewProps = props();
    const { rerender } = render(<PromptComposer {...viewProps} />);
    const textarea = screen.getByRole('textbox', { name: 'Message Pi' });
    Object.defineProperty(textarea, 'scrollHeight', { configurable: true, value: 240 });

    rerender(<PromptComposer {...viewProps} draft={'Several\nlines\nof\ncontent'} />);

    expect(textarea.style.height).toBe('240px');
  });
});

const commands: SessionCommandInfo[] = [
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

describe('PromptComposer commands', () => {
  it('opens a slash palette with descriptions, hints, and source badges', () => {
    render(<PromptComposer {...props()} commands={commands} draft="/" />);

    expect(screen.getByRole('listbox', { name: 'Pi commands' })).toBeTruthy();
    expect(screen.getByText('/model')).toBeTruthy();
    expect(screen.getByText('<provider/model>')).toBeTruthy();
    expect(screen.getByText('Select a model by its exact provider/id')).toBeTruthy();
    expect(screen.getByText('Template')).toBeTruthy();
    expect(screen.getByText('Confirm')).toBeTruthy();
    expect(screen.getByText('Terminal only')).toBeTruthy();
  });

  it('filters as the query grows and completes the active command with Enter', () => {
    const onDraftChange = vi.fn();
    const { rerender } = render(
      <PromptComposer {...props()} commands={commands} draft="/mo" onDraftChange={onDraftChange} />,
    );

    expect(screen.getByRole('option', { name: /\/model/ })).toBeTruthy();
    expect(screen.queryByRole('option', { name: /\/name/ })).toBeNull();

    rerender(
      <PromptComposer {...props()} commands={commands} draft="/" onDraftChange={onDraftChange} />,
    );
    const textarea = screen.getByRole('textbox', { name: 'Message Pi' });
    fireEvent.keyDown(textarea, { key: 'ArrowDown' });
    fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(onDraftChange).toHaveBeenLastCalledWith('/model ');
  });

  it('explains why a terminal-only command cannot run from the palette', () => {
    const onDraftChange = vi.fn();
    render(
      <PromptComposer {...props()} commands={commands} draft="/q" onDraftChange={onDraftChange} />,
    );

    const option = screen.getByRole('option', { name: /\/quit/ });
    fireEvent.click(option);

    expect(screen.getByRole('alert').textContent).toContain('Use End Session in Hurrdurr');
    expect(onDraftChange).not.toHaveBeenCalled();
  });

  it('routes a typed command through onRunCommand instead of a plain prompt', async () => {
    const onDraftChange = vi.fn();
    const onSubmit = vi.fn().mockResolvedValue(true);
    const onRunCommand = vi.fn().mockResolvedValue(true);
    render(
      <PromptComposer
        {...props(onSubmit)}
        commands={commands}
        draft="/thinking high"
        onDraftChange={onDraftChange}
        onRunCommand={onRunCommand}
      />,
    );

    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message Pi' }), { key: 'Enter' });

    await waitFor(() =>
      expect(onRunCommand).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'thinking' }),
        'high',
      ),
    );
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onDraftChange).toHaveBeenLastCalledWith('');
  });

  it('keeps the draft when a command requires confirmation', async () => {
    const onDraftChange = vi.fn();
    const onRunCommand = vi.fn().mockResolvedValue(false);
    render(
      <PromptComposer
        {...props()}
        commands={commands}
        draft="/compact focus"
        onDraftChange={onDraftChange}
        onRunCommand={onRunCommand}
      />,
    );

    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message Pi' }), { key: 'Enter' });

    await waitFor(() =>
      expect(onRunCommand).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'compact', policy: 'confirm' }),
        'focus',
      ),
    );
    expect(onDraftChange).not.toHaveBeenCalledWith('');
  });

  it('blocks unknown, unavailable, and shell commands with a clear error', async () => {
    const onRunCommand = vi.fn().mockResolvedValue(true);
    const { rerender } = render(
      <PromptComposer
        {...props()}
        commands={commands}
        draft="/mystery now"
        onRunCommand={onRunCommand}
      />,
    );
    const textarea = screen.getByRole('textbox', { name: 'Message Pi' });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain('not available in Hurrdurr');

    rerender(
      <PromptComposer {...props()} commands={commands} draft="/quit" onRunCommand={onRunCommand} />,
    );
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message Pi' }), { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain('Use End Session in Hurrdurr');

    rerender(
      <PromptComposer {...props()} commands={commands} draft="!ls" onRunCommand={onRunCommand} />,
    );
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message Pi' }), { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain(
      "Shell commands (! and !!) are only available in Pi's terminal",
    );
    expect(onRunCommand).not.toHaveBeenCalled();
  });
});

describe('PromptComposer attachments', () => {
  it('shows a selected file, submits its base64 content, and supports removal', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    render(<PromptComposer {...props(onSubmit)} />);
    const file = new File(['hello attachment'], 'notes.txt', { type: 'text/plain' });

    fireEvent.change(fileInput(), { target: { files: [file] } });

    expect(await screen.findByText('notes.txt')).toBeTruthy();
    expect(screen.getByText('16 B')).toBeTruthy();
    const thumbnail = document.querySelector('.attachment-file-icon');
    expect(thumbnail).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Send prompt' }));
    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith('', [
        {
          name: 'notes.txt',
          mimeType: 'text/plain',
          data: Buffer.from('hello attachment').toString('base64'),
        },
      ]),
    );
    await waitFor(() => expect(screen.queryByText('notes.txt')).toBeNull());

    fireEvent.change(fileInput(), { target: { files: [file] } });
    expect(await screen.findByText('notes.txt')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove notes.txt' }));
    expect(screen.queryByRole('list', { name: 'Pending attachments' })).toBeNull();
  });

  it('attaches and previews an image pasted from the clipboard without requiring text', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    const { container } = render(<PromptComposer {...props(onSubmit)} />);
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const image = new File([bytes], 'screenshot.png', { type: 'image/png' });
    const textarea = screen.getByRole('textbox', { name: 'Message Pi' });

    fireEvent.paste(textarea, {
      clipboardData: {
        files: [],
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => image }],
      },
    });

    expect(await screen.findByText('screenshot.png')).toBeTruthy();
    const thumbnail = container.querySelector<HTMLImageElement>('.attachment-thumbnail');
    expect(thumbnail?.src).toBe(`data:image/png;base64,${Buffer.from(bytes).toString('base64')}`);
    expect(
      (screen.getByRole('button', { name: 'Send prompt' }) as HTMLButtonElement).disabled,
    ).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Send prompt' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0]?.[0]).toBe('');
    expect(onSubmit.mock.calls[0]?.[1]).toEqual([
      {
        name: 'screenshot.png',
        mimeType: 'image/png',
        data: Buffer.from(bytes).toString('base64'),
      },
    ]);
  });

  it('does not intercept normal text pastes', async () => {
    render(<PromptComposer {...props()} />);
    const textarea = screen.getByRole('textbox', { name: 'Message Pi' });
    const notPrevented = fireEvent.paste(textarea, {
      clipboardData: { files: [], getData: () => 'plain text' },
    });

    expect(notPrevented).toBe(true);
    expect(screen.queryByRole('list', { name: 'Pending attachments' })).toBeNull();
  });

  it('reports empty, oversized, and excess attachments without reading them', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    render(<PromptComposer {...props(onSubmit)} />);
    const empty = new File([], 'empty.txt', { type: 'text/plain' });
    const oversized = new File(['content'], 'large.bin');
    Object.defineProperty(oversized, 'size', { value: MAX_ATTACHMENT_BYTES + 1 });

    fireEvent.change(fileInput(), { target: { files: [empty, oversized] } });

    expect((await screen.findByRole('alert')).textContent).toContain('empty.txt is empty');
    expect(screen.getByRole('alert').textContent).toContain('large.bin is larger than 10.0 MiB');
    expect(screen.queryByRole('list', { name: 'Pending attachments' })).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();

    const files = Array.from(
      { length: 6 },
      (_, index) => new File([String(index)], `${index}.txt`, { type: 'text/plain' }),
    );
    fireEvent.change(fileInput(), { target: { files } });
    expect(await screen.findAllByText(/^[0-5]\.txt$/)).toHaveLength(5);
    expect(screen.queryByText('5.txt')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('up to 5 files');
  });

  it('keeps a selected attachment when submission fails', async () => {
    const onSubmit = vi.fn().mockResolvedValue(false);
    render(<PromptComposer {...props(onSubmit)} />);
    fireEvent.change(fileInput(), {
      target: { files: [new File(['retry'], 'retry.txt', { type: 'text/plain' })] },
    });

    expect(await screen.findByText('retry.txt')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Send prompt' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(screen.getByText('retry.txt')).toBeTruthy();
  });
});
