// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { SessionSummary } from '../shared/types';
import { SessionView } from './SessionView';

const mocks = vi.hoisted(() => ({ prompt: vi.fn() }));
vi.mock('./api', () => ({
  api: {
    prompt: mocks.prompt,
    stop: vi.fn(),
    close: vi.fn(),
    keys: vi.fn(),
  },
}));

function liveSession(status: SessionSummary['status']): SessionSummary {
  return {
    id: 'live:t99',
    kind: 'live',
    paneId: 't99',
    path: '/tmp/session.jsonl',
    name: 'Draft test',
    cwd: '/tmp/project',
    preview: '',
    messageCount: 0,
    modified: '2026-01-01T00:00:00.000Z',
    status,
    mapping: 'mapped',
  };
}

function props() {
  return {
    busy: false,
    onBack: vi.fn(),
    onRefresh: vi.fn().mockResolvedValue(undefined),
    onChanged: vi.fn().mockResolvedValue(undefined),
    onClosed: vi.fn(),
    onResume: vi.fn(),
    onError: vi.fn(),
  };
}

describe('SessionView composer', () => {
  it('accepts a draft while working and submits it when the turn is done', async () => {
    mocks.prompt.mockClear();
    const viewProps = props();
    const { rerender } = render(
      <SessionView summary={liveSession('working')} detail={undefined} {...viewProps} />,
    );
    const input = screen.getByRole('textbox', { name: 'Message Pi' }) as HTMLTextAreaElement;
    expect(input.disabled).toBe(false);
    expect(input.placeholder).toBe('Draft next message…');

    fireEvent.change(input, { target: { value: 'Next task' } });
    expect((screen.getByRole('button', { name: 'Working' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(mocks.prompt).not.toHaveBeenCalled();

    const doneSummary = liveSession('done');
    rerender(<SessionView summary={doneSummary} detail={undefined} {...viewProps} />);
    expect(input.value).toBe('Next task');
    const send = screen.getByRole('button', { name: 'Send prompt' }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);

    await waitFor(() => expect(mocks.prompt).toHaveBeenCalledWith(doneSummary, 'Next task'));
  });
});
