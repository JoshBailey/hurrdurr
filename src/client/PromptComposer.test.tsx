// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_ATTACHMENT_BYTES } from '../shared/attachments';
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
