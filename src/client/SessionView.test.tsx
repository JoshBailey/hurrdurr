// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MessageItem, SessionDetail, SessionSummary, ToolItem } from '../shared/types';
import { ApiError } from './api';
import { SessionView } from './SessionView';

const mocks = vi.hoisted(() => ({
  prompt: vi.fn(),
  commands: vi.fn(),
  runCommand: vi.fn(),
  stop: vi.fn(),
  close: vi.fn(),
  rename: vi.fn(),
  models: vi.fn(),
  changeModel: vi.fn(),
  workingTreeDiff: vi.fn(),
  archiveWorkspace: vi.fn(),
  deleteSession: vi.fn(),
}));
vi.mock('./api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./api')>();
  return {
    ApiError: actual.ApiError,
    api: {
      prompt: mocks.prompt,
      commands: mocks.commands,
      runCommand: mocks.runCommand,
      sessionDiff: mocks.workingTreeDiff,
      archiveWorkspace: mocks.archiveWorkspace,
      deleteSession: mocks.deleteSession,
      stop: mocks.stop,
      close: mocks.close,
      rename: mocks.rename,
      models: mocks.models,
      changeModel: mocks.changeModel,
      keys: vi.fn(),
    },
  };
});

beforeEach(() => {
  mocks.commands.mockReset().mockResolvedValue({ commands: [] });
  mocks.runCommand.mockReset().mockResolvedValue({ ok: true });
});

afterEach(() => cleanup());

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

function openDiffFile(path: string): HTMLDetailsElement {
  const label = screen.getByText(path, { selector: '.diff-file-path' });
  const details = label.closest('details') as HTMLDetailsElement | null;
  expect(details).not.toBeNull();
  const summary = details!.querySelector('summary');
  expect(summary).not.toBeNull();
  expect(details!.open).toBe(false);
  fireEvent.click(summary!);
  expect(details!.open).toBe(true);
  return details!;
}

describe('SessionView stats', () => {
  it('shows current context consumption separately from cumulative tokens', () => {
    const summary = liveSession('idle');
    const detail: SessionDetail = {
      summary,
      items: [],
      stats: {
        model: 'openai/gpt-test',
        usage: {
          input: 64_000,
          output: 3_500,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          totalTokens: 67_500,
          cost: 0.25,
        },
        contextUsage: { tokens: 60_000, contextWindow: 200_000, percent: 30 },
      },
    };

    render(<SessionView summary={summary} detail={detail} {...props()} />);

    const meter = screen.getByRole('progressbar', {
      name: 'Context window consumption',
    }) as HTMLProgressElement;
    expect(meter.value).toBe(30);
    expect(meter.getAttribute('aria-valuetext')).toBe('60,000 of 200,000 context tokens (30.0%)');
    expect(screen.getByText(/Ctx 30%/)).toBeTruthy();
    expect(screen.getByText('64K/3.5K tok').getAttribute('title')).toBe(
      '67,500 cumulative processed tokens: 64,000 input + 3,500 output + 0 cache reads + 0 cache writes. Cached context is counted on each model call.',
    );
  });

  it('shows pending context usage after compaction without a stale meter', () => {
    const summary = liveSession('idle');
    const detail: SessionDetail = {
      summary,
      items: [],
      stats: {
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          totalTokens: 0,
          cost: 0,
        },
        contextUsage: { tokens: null, contextWindow: 200_000, percent: null },
      },
    };

    render(<SessionView summary={summary} detail={detail} {...props()} />);

    expect(screen.getByText('Ctx ?/200K')).toBeTruthy();
    expect(screen.queryByRole('progressbar', { name: 'Context window consumption' })).toBeNull();
  });

  function changeableDetail(summary: SessionSummary): SessionDetail {
    return {
      summary,
      items: [],
      stats: {
        model: 'openai/gpt-test',
        thinkingLevel: 'medium',
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          totalTokens: 0,
          cost: 0,
        },
      },
    };
  }

  it('changes the model and effort from the stats badge', async () => {
    const summary = liveSession('idle');
    const onChanged = vi.fn().mockResolvedValue(undefined);
    mocks.models.mockResolvedValue({
      models: [
        { provider: 'openai', id: 'gpt-test' },
        { provider: 'openrouter', id: 'anthropic/claude-sonnet-5' },
      ],
    });
    mocks.changeModel.mockResolvedValue({ ok: true });

    render(
      <SessionView
        summary={summary}
        detail={changeableDetail(summary)}
        {...props()}
        onChanged={onChanged}
      />,
    );

    const badge = screen.getByRole('button', {
      name: 'Change model and effort (currently openai/gpt-test:medium)',
    });
    // Model and effort share one chip, and the pencil marks it as editable. The <bdi>
    // keeps the id left-to-right while CSS truncates the provider prefix first.
    expect(badge.textContent).toBe('openai/gpt-test:medium');
    expect(badge.querySelector('bdi')?.textContent).toBe('openai/gpt-test:medium');
    expect(badge.querySelector('svg')).not.toBeNull();

    fireEvent.click(badge);

    const modelInput = screen.getByLabelText(/^Model\b/) as HTMLInputElement;
    expect(modelInput.value).toBe('openai/gpt-test');
    const effort = screen.getByLabelText('Effort') as HTMLSelectElement;
    expect(effort.value).toBe('medium');

    fireEvent.click(await screen.findByRole('button', { name: 'Show model suggestions' }));
    await waitFor(() => {
      expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(2);
    });

    fireEvent.change(modelInput, {
      target: { value: 'openrouter/anthropic/claude-sonnet-5' },
    });
    fireEvent.change(effort, { target: { value: 'high' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() => {
      expect(mocks.changeModel).toHaveBeenCalledWith(summary, {
        model: 'openrouter/anthropic/claude-sonnet-5',
        thinkingLevel: 'high',
      });
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(screen.queryByRole('dialog', { name: 'Change model' })).toBeNull();
  });

  it('keeps the current model when only the effort changes', async () => {
    const summary = liveSession('idle');
    mocks.models.mockResolvedValue({ models: [] });
    mocks.changeModel.mockResolvedValue({ ok: true });

    render(<SessionView summary={summary} detail={changeableDetail(summary)} {...props()} />);

    fireEvent.click(
      screen.getByRole('button', {
        name: 'Change model and effort (currently openai/gpt-test:medium)',
      }),
    );
    fireEvent.change(screen.getByLabelText(/^Model\b/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() => {
      expect(mocks.changeModel).toHaveBeenCalledWith(summary, { thinkingLevel: 'medium' });
    });
  });

  it('disables the badge while Pi is working or for historical sessions', () => {
    const working = liveSession('working');
    const { unmount } = render(
      <SessionView summary={working} detail={changeableDetail(working)} {...props()} />,
    );
    expect(
      (
        screen.getByRole('button', {
          name: 'Change model and effort (currently openai/gpt-test:medium)',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    unmount();

    const history: SessionSummary = {
      ...liveSession('idle'),
      id: 'history:abc',
      kind: 'history',
      paneId: undefined,
      status: undefined,
    };
    render(<SessionView summary={history} detail={changeableDetail(history)} {...props()} />);
    expect(screen.queryByRole('button', { name: /Change model/ })).toBeNull();
    expect(screen.getByText('openai/gpt-test:medium')).toBeTruthy();
  });
});

describe('SessionView transcript scrolling', () => {
  function emptyDetail(summary: SessionSummary): SessionDetail {
    return {
      summary,
      items: [],
      stats: {
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          totalTokens: 0,
          cost: 0,
        },
      },
    };
  }

  function setScrollMetrics(scroller: HTMLDivElement, scrollHeight: () => number) {
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, get: scrollHeight },
      clientHeight: { configurable: true, value: 400 },
    });
  }

  function setRect(element: Element, top: number) {
    Object.defineProperty(element, 'getBoundingClientRect', {
      configurable: true,
      value: () => ({
        top,
        bottom: top + 40,
        height: 40,
        left: 0,
        right: 400,
        width: 400,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }),
    });
  }

  /**
   * Models layout the way a browser reports it: the scroller's viewport starts at y = 100
   * and every message keeps a fixed document offset, so its rect moves as the reader
   * scrolls. Jump targets are measured from these rects, not from a cached index.
   */
  function setLayout(scroller: HTMLDivElement, documentTops: [Element, number, number?][]) {
    setRect(scroller, 100);
    for (const [element, documentTop, documentHeight = 40] of documentTops) {
      Object.defineProperty(element, 'getBoundingClientRect', {
        configurable: true,
        value: () => {
          const top = 100 + documentTop - scroller.scrollTop;
          return {
            top,
            bottom: top + documentHeight,
            height: documentHeight,
            left: 0,
            right: 400,
            width: 400,
            x: 0,
            y: top,
            toJSON: () => ({}),
          };
        },
      });
    }
  }

  // Exchanges sit a fixed distance apart, so prompt positions are predictable.
  const TURN_HEIGHT = 800;

  function conversationDetail(summary: SessionSummary, turns = 3): SessionDetail {
    const items: MessageItem[] = [];
    for (let turn = 1; turn <= turns; turn += 1) {
      items.push({
        id: `q${turn}`,
        type: 'message',
        role: 'user',
        content: [{ type: 'text', text: `Question ${turn}` }],
        timestamp: turn * 2 - 1,
      });
      items.push({
        id: `a${turn}`,
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: `Answer ${turn}` }],
        timestamp: turn * 2,
      });
    }
    return { ...emptyDetail(summary), items };
  }

  function conversationLayout(scroller: HTMLDivElement): [Element, number, number?][] {
    const prompts = Array.from(
      scroller.querySelectorAll<HTMLElement>('.message[data-role="user"]'),
    );
    const answers = Array.from(scroller.querySelectorAll<HTMLElement>('.assistant-content'));
    return [
      ...prompts.map((prompt, index): [Element, number, number?] => [
        prompt,
        100 + index * TURN_HEIGHT,
      ]),
      ...answers.map((answer, index): [Element, number, number?] => [
        answer,
        100 + index * TURN_HEIGHT + 400,
        300,
      ]),
    ];
  }

  it('jumps to the bottom of the chat and resumes following new content', () => {
    const summary = liveSession('working');
    const detail = emptyDetail(summary);
    const { rerender } = render(<SessionView summary={summary} detail={detail} {...props()} />);
    const scroller = screen.getByRole('region', {
      name: 'Session transcript',
    }) as HTMLDivElement;
    let scrollHeight = 1200;
    setScrollMetrics(scroller, () => scrollHeight);

    scroller.scrollTop = 200;
    fireEvent.scroll(scroller);
    const bottom = screen.getByRole('button', { name: 'Scroll to bottom of chat' });
    fireEvent.click(bottom);

    expect(scroller.scrollTop).toBe(1200);
    expect(screen.queryByRole('button', { name: 'Scroll to bottom of chat' })).toBeNull();
    expect(document.activeElement).toBe(scroller);

    scrollHeight = 1600;
    rerender(<SessionView summary={summary} detail={{ ...detail }} {...props()} />);
    expect(scroller.scrollTop).toBe(1600);
  });

  it('keeps the reading position when new content arrives while scrolled up', () => {
    const summary = liveSession('working');
    const detail = emptyDetail(summary);
    const { rerender } = render(<SessionView summary={summary} detail={detail} {...props()} />);
    const scroller = screen.getByRole('region', {
      name: 'Session transcript',
    }) as HTMLDivElement;
    let scrollHeight = 1200;
    setScrollMetrics(scroller, () => scrollHeight);

    scroller.scrollTop = 200;
    fireEvent.scroll(scroller);
    scrollHeight = 1600;
    rerender(<SessionView summary={summary} detail={{ ...detail }} {...props()} />);

    expect(scroller.scrollTop).toBe(200);
    expect(screen.getByRole('button', { name: 'Scroll to bottom of chat' })).toBeTruthy();

    scroller.scrollTop = 1150;
    fireEvent.scroll(scroller);
    expect(screen.queryByRole('button', { name: 'Scroll to bottom of chat' })).toBeNull();
  });

  it('walks back through earlier prompts when pressed repeatedly', () => {
    const summary = liveSession('working');
    const detail = conversationDetail(summary);
    const { rerender } = render(<SessionView summary={summary} detail={detail} {...props()} />);
    const scroller = screen.getByRole('region', {
      name: 'Session transcript',
    }) as HTMLDivElement;
    let scrollHeight = 2400;
    setScrollMetrics(scroller, () => scrollHeight);
    setLayout(scroller, conversationLayout(scroller));

    // Scrolled up far enough to have left the bottom while the newest prompt sits above
    // the top edge.
    scroller.scrollTop = 1800;
    fireEvent.scroll(scroller);

    // Each press parks the next prompt at the 8px tolerance, then walks to the previous one.
    fireEvent.click(screen.getByRole('button', { name: 'Scroll to previous user input' }));
    expect(scroller.scrollTop).toBe(1692);
    expect(document.activeElement).toBe(scroller);

    fireEvent.click(screen.getByRole('button', { name: 'Scroll to previous user input' }));
    expect(scroller.scrollTop).toBe(892);

    fireEvent.click(screen.getByRole('button', { name: 'Scroll to previous user input' }));
    expect(scroller.scrollTop).toBe(92);
    const previousInput = screen.getByRole('button', {
      name: 'Scroll to previous user input',
    }) as HTMLButtonElement;
    expect(previousInput.disabled).toBe(true);

    // Walking back is a reading aid, not a resume of live following.
    scrollHeight = 2800;
    rerender(<SessionView summary={summary} detail={{ ...detail }} {...props()} />);
    expect(scroller.scrollTop).toBe(92);
  });

  it('walks forward through later prompts when pressed repeatedly', () => {
    const summary = liveSession('working');
    const detail = conversationDetail(summary, 3);
    render(<SessionView summary={summary} detail={detail} {...props()} />);
    const scroller = screen.getByRole('region', {
      name: 'Session transcript',
    }) as HTMLDivElement;
    setScrollMetrics(scroller, () => 2400);
    setLayout(scroller, conversationLayout(scroller));
    const nextInput = () =>
      screen.getByRole('button', { name: 'Scroll to next user input' }) as HTMLButtonElement;

    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    expect(nextInput().disabled).toBe(false);

    fireEvent.click(nextInput());
    expect(scroller.scrollTop).toBe(92);
    expect(document.activeElement).toBe(scroller);

    fireEvent.click(nextInput());
    expect(scroller.scrollTop).toBe(892);

    fireEvent.click(nextInput());
    expect(scroller.scrollTop).toBe(1692);
    expect(nextInput().disabled).toBe(true);
  });

  it('only enables the user-input jump once an input is above the viewport', () => {
    const summary = liveSession('working');
    render(<SessionView summary={summary} detail={conversationDetail(summary)} {...props()} />);
    const scroller = screen.getByRole('region', {
      name: 'Session transcript',
    }) as HTMLDivElement;
    setScrollMetrics(scroller, () => 2400);
    setLayout(scroller, conversationLayout(scroller));

    // The first prompt is below the top edge, so nothing earlier is off screen above it.
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    const previousInput = screen.getByRole('button', {
      name: 'Scroll to previous user input',
    }) as HTMLButtonElement;
    expect(previousInput.disabled).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: 'Scroll to next user input',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(
      (
        screen.getByRole('button', {
          name: 'Scroll to bottom of chat',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);

    scroller.scrollTop = 400;
    fireEvent.scroll(scroller);
    expect(previousInput.disabled).toBe(false);
  });

  it('keeps upward jumps available at the bottom while the bottom jump disables', () => {
    const summary = liveSession('working');
    render(<SessionView summary={summary} detail={conversationDetail(summary)} {...props()} />);
    const scroller = screen.getByRole('region', {
      name: 'Session transcript',
    }) as HTMLDivElement;
    setScrollMetrics(scroller, () => 2400);
    setLayout(scroller, conversationLayout(scroller));
    const previousInput = () =>
      screen.getByRole('button', { name: 'Scroll to previous user input' }) as HTMLButtonElement;
    const nextInput = () =>
      screen.getByRole('button', { name: 'Scroll to next user input' }) as HTMLButtonElement;
    const bottomJump = () =>
      screen.getByRole('button', { name: 'Scroll to bottom of chat' }) as HTMLButtonElement;

    // At the bottom the newest prompt is above the top edge; it stays reachable.
    scroller.scrollTop = 2000;
    fireEvent.scroll(scroller);
    expect(previousInput().disabled).toBe(false);
    expect(nextInput().disabled).toBe(true);
    expect(bottomJump().disabled).toBe(true);

    // A nudge inside the 100px bottom tolerance still counts as following the bottom.
    scroller.scrollTop = 1950;
    fireEvent.scroll(scroller);
    expect(previousInput().disabled).toBe(false);
    expect(bottomJump().disabled).toBe(true);

    // Once the reader is clearly scrolled up, the bottom jump enables.
    scroller.scrollTop = 1900;
    fireEvent.scroll(scroller);
    expect(bottomJump().disabled).toBe(false);
  });

  it('walks back through agent outputs when pressed repeatedly', () => {
    const summary = liveSession('working');
    const detail = conversationDetail(summary, 2);
    render(<SessionView summary={summary} detail={detail} {...props()} />);
    const scroller = screen.getByRole('region', {
      name: 'Session transcript',
    }) as HTMLDivElement;
    setScrollMetrics(scroller, () => 2400);
    setLayout(scroller, conversationLayout(scroller));
    const previousAgent = () =>
      screen.getByRole('button', { name: 'Scroll to previous agent output' }) as HTMLButtonElement;

    // Inside the newest answer: the first press reaches its start.
    scroller.scrollTop = 1400;
    fireEvent.scroll(scroller);
    expect(previousAgent().disabled).toBe(false);
    fireEvent.click(previousAgent());
    expect(scroller.scrollTop).toBe(1292);
    expect(document.activeElement).toBe(scroller);

    // Already at the top: the next press steps to the earlier answer.
    expect(previousAgent().disabled).toBe(false);
    fireEvent.click(previousAgent());
    expect(scroller.scrollTop).toBe(492);
    expect(previousAgent().disabled).toBe(true);
  });

  it('walks forward through later agent outputs when pressed repeatedly', () => {
    const summary = liveSession('working');
    const detail = conversationDetail(summary, 3);
    render(<SessionView summary={summary} detail={detail} {...props()} />);
    const scroller = screen.getByRole('region', {
      name: 'Session transcript',
    }) as HTMLDivElement;
    setScrollMetrics(scroller, () => 2400);
    setLayout(scroller, conversationLayout(scroller));
    const nextAgent = () =>
      screen.getByRole('button', { name: 'Scroll to next agent output' }) as HTMLButtonElement;

    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    expect(nextAgent().disabled).toBe(false);

    fireEvent.click(nextAgent());
    expect(scroller.scrollTop).toBe(492);
    expect(document.activeElement).toBe(scroller);

    fireEvent.click(nextAgent());
    expect(scroller.scrollTop).toBe(1292);

    fireEvent.click(nextAgent());
    expect(scroller.scrollTop).toBe(2092);
    expect(nextAgent().disabled).toBe(true);
  });

  it('advances after a previous jump even when scroll rounding parks past the tolerance', () => {
    const summary = liveSession('working');
    const detail = conversationDetail(summary, 3);
    render(<SessionView summary={summary} detail={detail} {...props()} />);
    const scroller = screen.getByRole('region', {
      name: 'Session transcript',
    }) as HTMLDivElement;
    setScrollMetrics(scroller, () => 2400);
    // Browsers round scroll offsets to device pixels, which can leave a parked target
    // slightly more than 8px below the top edge (8.25px here).
    let scrollTop = 0;
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.round(value);
      },
    });
    const prompts = Array.from(
      scroller.querySelectorAll<HTMLElement>('.message[data-role="user"]'),
    );
    const answers = Array.from(scroller.querySelectorAll<HTMLElement>('.assistant-content'));
    if (prompts.length < 3 || answers.length < 3) throw new Error('Expected three turns');
    setLayout(scroller, [
      [prompts[0]!, 100],
      [prompts[1]!, 900],
      [prompts[2]!, 1700],
      [answers[0]!, 500, 300],
      [answers[1]!, 1300.25, 300],
      [answers[2]!, 2100, 300],
    ]);

    scroller.scrollTop = 1400;
    fireEvent.scroll(scroller);
    fireEvent.click(screen.getByRole('button', { name: 'Scroll to previous agent output' }));
    expect(scroller.scrollTop).toBe(1292);

    const next = screen.getByRole('button', {
      name: 'Scroll to next agent output',
    }) as HTMLButtonElement;
    expect(next.disabled).toBe(false);
    fireEvent.click(next);
    expect(scroller.scrollTop).toBe(2092);
  });

  it('disables next once the last target cannot scroll any further', () => {
    const summary = liveSession('working');
    const detail = conversationDetail(summary, 3);
    render(<SessionView summary={summary} detail={detail} {...props()} />);
    const scroller = screen.getByRole('region', {
      name: 'Session transcript',
    }) as HTMLDivElement;
    setScrollMetrics(scroller, () => 2400);
    // Model the browser clamping scrollTop at the end of the transcript.
    let scrollTop = 0;
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.min(2000, Math.max(0, value));
      },
    });
    setLayout(scroller, conversationLayout(scroller));
    const nextAgent = () =>
      screen.getByRole('button', { name: 'Scroll to next agent output' }) as HTMLButtonElement;
    const previousAgent = () =>
      screen.getByRole('button', { name: 'Scroll to previous agent output' }) as HTMLButtonElement;

    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    fireEvent.click(nextAgent());
    fireEvent.click(nextAgent());
    fireEvent.click(nextAgent());

    // The last answer's top cannot reach the viewport top, so next must retire rather than
    // staying enabled with a no-op jump.
    expect(scroller.scrollTop).toBe(2000);
    expect(nextAgent().disabled).toBe(true);
    expect(previousAgent().disabled).toBe(false);
  });

  it('targets the answer bubble instead of earlier thinking in the same message', () => {
    const summary = liveSession('working');
    const detail: SessionDetail = {
      ...emptyDetail(summary),
      items: [
        {
          id: 'q1',
          type: 'message',
          role: 'user',
          content: [{ type: 'text', text: 'Question' }],
          timestamp: 1,
        },
        {
          id: 'a1',
          type: 'message',
          role: 'assistant',
          content: [
            { type: 'thinking', text: 'Long reasoning before the answer' },
            { type: 'text', text: 'Answer' },
          ],
          timestamp: 2,
        },
      ],
    };
    render(<SessionView summary={summary} detail={detail} {...props()} />);
    const scroller = screen.getByRole('region', {
      name: 'Session transcript',
    }) as HTMLDivElement;
    setScrollMetrics(scroller, () => 3000);
    const prompt = scroller.querySelector<HTMLElement>('.message[data-role="user"]');
    const message = scroller.querySelector<HTMLElement>('.message[data-role="assistant"]');
    const answer = scroller.querySelector<HTMLElement>('.assistant-content');
    if (!prompt || !message || !answer) throw new Error('Expected prompt, message, and answer');
    // The message spans the viewport with a long thinking block first and the answer below.
    setLayout(scroller, [
      [prompt, 100],
      [message, 200, 2000],
      [answer, 1000, 1200],
    ]);
    const previousAgent = () =>
      screen.getByRole('button', { name: 'Scroll to previous agent output' }) as HTMLButtonElement;
    const nextAgent = () =>
      screen.getByRole('button', { name: 'Scroll to next agent output' }) as HTMLButtonElement;

    // Scrolled inside thinking only: the tall message must not trigger a thinking jump,
    // but the answer below is still reachable with Next.
    scroller.scrollTop = 400;
    fireEvent.scroll(scroller);
    expect(previousAgent().disabled).toBe(true);
    expect(nextAgent().disabled).toBe(false);

    // Inside the answer, Previous lands on the answer bubble's top, not the message top.
    scroller.scrollTop = 1300;
    fireEvent.scroll(scroller);
    expect(previousAgent().disabled).toBe(false);
    fireEvent.click(previousAgent());
    expect(scroller.scrollTop).toBe(992);
    expect(previousAgent().disabled).toBe(true);
    expect(nextAgent().disabled).toBe(true);
  });

  it('ignores tool cards when choosing an agent output', () => {
    const summary = liveSession('working');
    const detail: SessionDetail = {
      ...emptyDetail(summary),
      items: [
        {
          id: 'q1',
          type: 'message',
          role: 'user',
          content: [{ type: 'text', text: 'Question' }],
          timestamp: 1,
        },
        {
          id: 't1',
          type: 'tool',
          callId: 'call-1',
          name: 'read',
          arguments: { path: 'src/client/SessionView.tsx' },
          timestamp: 2,
          status: 'completed',
          result: [{ type: 'text', text: 'output' }],
        },
      ],
    };
    render(<SessionView summary={summary} detail={detail} {...props()} />);
    const scroller = screen.getByRole('region', {
      name: 'Session transcript',
    }) as HTMLDivElement;
    setScrollMetrics(scroller, () => 2400);
    const prompt = scroller.querySelector<HTMLElement>('.message[data-role="user"]');
    const tool = scroller.querySelector<HTMLElement>('.tool-call');
    if (!prompt || !tool) throw new Error('Expected prompt and tool');
    setLayout(scroller, [
      [prompt, 100],
      [tool, 600, 1200],
    ]);

    scroller.scrollTop = 800;
    fireEvent.scroll(scroller);
    expect(
      (
        screen.getByRole('button', {
          name: 'Scroll to previous agent output',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole('button', {
          name: 'Scroll to next agent output',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});

describe('SessionView working indicator', () => {
  it('shows the spinning logo only while Pi is working', () => {
    const summary = liveSession('working');
    const detail: SessionDetail = {
      summary,
      items: [
        {
          id: 'latest-message',
          type: 'message',
          role: 'assistant',
          content: [{ type: 'text', text: 'Latest response' }],
          timestamp: 1,
        },
      ],
      stats: {
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          totalTokens: 0,
          cost: 0,
        },
      },
    };
    const { rerender } = render(<SessionView summary={summary} detail={detail} {...props()} />);

    const indicator = screen.getByRole('status', { name: 'Pi is working' });
    expect(indicator.className).toBe('working-indicator');
    expect(indicator.previousElementSibling?.className).toBe('transcript');
    expect(indicator.parentElement?.className).toBe('conversation-scroll');
    expect(within(indicator).getByText('Working…')).toBeTruthy();
    expect(indicator.querySelector('.working-logo img')?.getAttribute('src')).toBe(
      '/icons/icon-192.png',
    );

    const doneSummary = liveSession('done');
    rerender(
      <SessionView
        summary={doneSummary}
        detail={{ ...detail, summary: doneSummary }}
        {...props()}
      />,
    );
    expect(screen.queryByRole('status', { name: 'Pi is working' })).toBeNull();
  });
});

describe('SessionView detached subagent work', () => {
  const usage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
    totalTokens: 0,
    cost: 0,
  };

  it('shows detached subagent work above the composer while Pi is idle', () => {
    const summary = { ...liveSession('idle'), asyncRuns: { active: 1 } };
    render(<SessionView summary={summary} detail={undefined} {...props()} />);

    const status = screen.getByRole('status', { name: '1 subagent run still working' });
    expect(status.className).toBe('async-work-status');
    expect(within(status).getByText('1 subagent run still working')).toBeTruthy();
    expect(status.closest('.conversation-scroll')).toBeNull();
    expect(status.parentElement?.className).toBe('conversation-container');
    const composer = screen.getByRole('textbox', { name: 'Message Pi' });
    expect(
      status.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('shows the Pi working indicator instead during a live turn', () => {
    const summary = { ...liveSession('working'), asyncRuns: { active: 2 } };
    const detail: SessionDetail = { summary, items: [], stats: { usage } };
    render(<SessionView summary={summary} detail={detail} {...props()} />);

    expect(screen.getByRole('status', { name: 'Pi is working' })).toBeTruthy();
    expect(screen.queryByText(/subagent runs? still working/)).toBeNull();
  });

  it('shows neither status when asyncRuns is absent', () => {
    const summary = liveSession('idle');
    const detail: SessionDetail = { summary, items: [], stats: { usage } };
    render(<SessionView summary={summary} detail={detail} {...props()} />);

    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/still working/)).toBeNull();
  });
});

describe('SessionView task area', () => {
  it('pins current tasks between the transcript and composer', () => {
    const summary = liveSession('working');
    const detail: SessionDetail = {
      summary,
      items: [
        {
          id: 'tool-subagent',
          type: 'tool',
          callId: 'call-subagent',
          name: 'subagent',
          arguments: { agent: 'Explore', task: 'Inspect transcript activity' },
          timestamp: 1,
          status: 'running',
        },
        {
          id: 'tool-create',
          type: 'tool',
          callId: 'call-create',
          name: 'TaskCreate',
          arguments: { subject: 'Improve task activity' },
          timestamp: 1,
          status: 'completed',
          result: [{ type: 'text', text: 'Task #42 created successfully.' }],
        },
      ],
      stats: {
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          totalTokens: 0,
          cost: 0,
        },
      },
    };
    const { rerender } = render(<SessionView summary={summary} detail={detail} {...props()} />);

    const transcript = screen.getByRole('region', { name: 'Session transcript' });
    const subagents = screen.getByRole('region', { name: 'Subagent progress' });
    const tasks = screen.getByRole('region', { name: 'Session tasks' });
    const subagentToggle = within(subagents).getByRole('button', { name: /^Subagents/ });
    expect(subagentToggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(subagentToggle);
    const composer = screen.getByRole('textbox', { name: 'Message Pi' });
    expect(
      transcript.compareDocumentPosition(subagents) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      subagents.compareDocumentPosition(tasks) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(tasks.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(subagents).getByRole('img', { name: 'Running' })).toBeTruthy();
    expect(within(tasks).getByRole('img', { name: 'Pending' })).toBeTruthy();

    const withUpdate: SessionDetail = {
      ...detail,
      items: [
        ...detail.items,
        {
          id: 'tool-update',
          type: 'tool',
          callId: 'call-update',
          name: 'TaskUpdate',
          arguments: { taskId: '42', status: 'in_progress' },
          timestamp: 2,
          status: 'completed',
          result: [{ type: 'text', text: 'Updated task #42 status' }],
        },
      ],
    };
    rerender(<SessionView summary={summary} detail={withUpdate} {...props()} />);
    expect(screen.getByRole('img', { name: 'In progress' })).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'Pending' })).toBeNull();
    expect(screen.getAllByText('Improve task activity')).toHaveLength(1);
  });
});

describe('SessionView session changes', () => {
  const workspace = {
    projectPath: '/tmp/project',
    worktreePath: '/tmp/state/worktrees/test',
    branch: 'hurrdurr/session-test',
    archived: false,
  };
  it('shows the transcript, composer, and diff together on desktop', async () => {
    mocks.workingTreeDiff.mockClear();
    mocks.workingTreeDiff.mockResolvedValue({
      patch: '',
      truncated: false,
      workspace,
    });
    const summary = liveSession('idle');

    render(<SessionView summary={summary} detail={undefined} desktop {...props()} />);

    expect(screen.getByRole('region', { name: 'Conversation' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Session transcript' })).toBeTruthy();
    expect(await screen.findByRole('region', { name: 'Session changes' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Message Pi' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Session content' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back to sessions' })).toBeNull();
    expect(mocks.workingTreeDiff).toHaveBeenCalledWith(summary);
  });

  it('refreshes the diff when the session identity changes', async () => {
    mocks.workingTreeDiff.mockReset();
    mocks.workingTreeDiff
      .mockResolvedValueOnce({
        patch: '+const revision = 1;',
        truncated: false,
        workspace,
      })
      .mockResolvedValueOnce({
        patch: '+const revision = 2;',
        truncated: false,
        workspace,
      });
    const summary = liveSession('working');
    const viewProps = props();
    const { rerender } = render(
      <SessionView summary={summary} detail={undefined} desktop {...viewProps} />,
    );

    await screen.findByText('Changes', { selector: '.diff-file-path' });
    openDiffFile('Changes');
    expect(await screen.findByText('+const revision = 1;')).toBeTruthy();

    // Following a session that ended into History, or a resume that moved it to a new
    // pane, changes its identity — that always reloads.
    rerender(
      <SessionView
        summary={{ ...summary, id: 'live:t100', paneId: 't100' }}
        detail={undefined}
        desktop
        {...viewProps}
      />,
    );

    await screen.findByText('Changes', { selector: '.diff-file-path' });
    openDiffFile('Changes');
    expect(await screen.findByText('+const revision = 2;')).toBeTruthy();
    expect(screen.queryByText('+const revision = 1;')).toBeNull();
    expect(mocks.workingTreeDiff).toHaveBeenCalledTimes(2);
  });

  it('does not reload the diff for a write that only bumps the modification time', async () => {
    mocks.workingTreeDiff.mockReset();
    mocks.workingTreeDiff.mockResolvedValue({
      patch: '+const revision = 1;',
      truncated: false,
      workspace,
    });
    const summary = liveSession('working');
    const viewProps = props();
    const { rerender } = render(
      <SessionView summary={summary} detail={undefined} desktop {...viewProps} />,
    );

    await screen.findByText('Changes', { selector: '.diff-file-path' });
    openDiffFile('Changes');
    expect(await screen.findByText('+const revision = 1;')).toBeTruthy();

    // Every append moves `modified`, `messageCount`, and `preview`; reloading a git diff
    // for each one turned a working session into a stream of diff requests.
    rerender(
      <SessionView
        summary={{
          ...summary,
          modified: '2026-01-01T00:01:00.000Z',
          messageCount: summary.messageCount + 4,
          preview: 'A newer message',
        }}
        detail={undefined}
        desktop
        {...viewProps}
      />,
    );

    expect(mocks.workingTreeDiff).toHaveBeenCalledTimes(1);
  });

  it('refreshes the diff when an edit succeeds, but not when one fails', async () => {
    mocks.workingTreeDiff.mockClear();
    mocks.workingTreeDiff
      .mockResolvedValueOnce({
        patch: '+const revision = 1;',
        truncated: false,
        workspace,
      })
      .mockResolvedValueOnce({
        patch: '+const revision = 2;',
        truncated: false,
        workspace,
      });
    const summary = liveSession('working');
    const firstEdit: ToolItem = {
      id: 'edit-1',
      type: 'tool',
      callId: 'call-1',
      name: 'edit',
      arguments: { path: 'first.ts' },
      timestamp: 1,
      status: 'running',
    };
    const secondEdit: ToolItem = {
      ...firstEdit,
      id: 'edit-2',
      callId: 'call-2',
      arguments: { path: 'second.ts' },
    };
    const detail: SessionDetail = {
      summary,
      items: [firstEdit, secondEdit],
      stats: {
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          totalTokens: 0,
          cost: 0,
        },
      },
    };
    const viewProps = props();
    const { rerender } = render(
      <SessionView summary={summary} detail={detail} desktop {...viewProps} />,
    );

    await screen.findByText('Changes', { selector: '.diff-file-path' });
    openDiffFile('Changes');
    expect(await screen.findByText('+const revision = 1;')).toBeTruthy();

    const failedSecondEdit: ToolItem = { ...secondEdit, status: 'error', isError: true };
    rerender(
      <SessionView
        summary={summary}
        detail={{ ...detail, items: [firstEdit, failedSecondEdit] }}
        desktop
        {...viewProps}
      />,
    );
    expect(mocks.workingTreeDiff).toHaveBeenCalledTimes(1);

    rerender(
      <SessionView
        summary={summary}
        detail={{
          ...detail,
          items: [{ ...firstEdit, status: 'completed' }, failedSecondEdit],
        }}
        desktop
        {...viewProps}
      />,
    );

    expect(await screen.findByText('+const revision = 2;')).toBeTruthy();
    expect(
      (
        screen
          .getByText('Changes', { selector: '.diff-file-path' })
          .closest('details') as HTMLDetailsElement | null
      )?.open,
    ).toBe(true);
    expect(mocks.workingTreeDiff).toHaveBeenCalledTimes(2);
  });

  it('toggles between the transcript and the current Git diff', async () => {
    mocks.workingTreeDiff.mockClear();
    mocks.workingTreeDiff.mockResolvedValue({
      patch: [
        'diff --git a/example.ts b/example.ts',
        'index 0000000..1111111 100644',
        '--- a/example.ts',
        '+++ b/example.ts',
        '@@ -0,0 +1 @@',
        '+const ready = true;',
      ].join('\n'),
      truncated: false,
      workspace,
    });
    const summary = liveSession('idle');
    const detail: SessionDetail = {
      summary,
      items: [],
      stats: {
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          totalTokens: 0,
          cost: 0,
        },
      },
    };
    render(<SessionView summary={summary} detail={detail} {...props()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Changes' }));

    const fileLabel = await screen.findByText('example.ts', { selector: '.diff-file-path' });
    const fileDetails = fileLabel.closest('details') as HTMLDetailsElement | null;
    expect(fileDetails?.open).toBe(false);
    expect(fileDetails?.querySelector('.diff-additions')?.textContent).toBe('+1');
    openDiffFile('example.ts');
    expect(await screen.findByText('+const ready = true;')).toBeTruthy();
    expect(screen.getByText('Session changes')).toBeTruthy();
    expect(screen.getByText('1 file changed')).toBeTruthy();
    expect(mocks.workingTreeDiff).toHaveBeenCalledWith(summary);
    expect(screen.queryByRole('textbox', { name: 'Message Pi' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Changes' }).getAttribute('aria-pressed')).toBe(
      'true',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Transcript' }));
    expect(screen.getByRole('textbox', { name: 'Message Pi' })).toBeTruthy();
    expect(screen.queryByLabelText('Session diff')).toBeNull();
  });

  it('offers managed diffs and workspace controls for historical sessions', async () => {
    mocks.workingTreeDiff.mockClear();
    mocks.workingTreeDiff.mockResolvedValue({ patch: '', truncated: false, workspace });
    const summary: SessionSummary = {
      ...liveSession('idle'),
      id: 'history:test',
      kind: 'history',
      paneId: undefined,
    };
    const viewProps = props();
    const { rerender } = render(
      <SessionView summary={summary} detail={undefined} {...viewProps} />,
    );

    expect(screen.getByRole('group', { name: 'Session content' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Changes' }));
    expect(await screen.findByRole('region', { name: 'Session changes' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Archive workspace' })).toBeTruthy();

    rerender(<SessionView summary={summary} detail={undefined} desktop {...viewProps} />);
    expect(screen.getByRole('region', { name: 'Session transcript' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Session changes' })).toBeTruthy();
    expect(mocks.workingTreeDiff).toHaveBeenCalledWith(summary);
  });

  it('archives a clean historical workspace and reloads its committed diff', async () => {
    mocks.workingTreeDiff.mockClear();
    mocks.archiveWorkspace.mockClear();
    mocks.workingTreeDiff
      .mockResolvedValueOnce({ patch: '', truncated: false, workspace })
      .mockResolvedValueOnce({
        patch: '',
        truncated: false,
        workspace: { ...workspace, archived: true },
      });
    mocks.archiveWorkspace.mockResolvedValue({
      workspace: { ...workspace, archived: true },
    });
    const summary: SessionSummary = {
      ...liveSession('idle'),
      id: 'history:archive',
      kind: 'history',
      paneId: undefined,
    };
    const viewProps = props();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<SessionView summary={summary} detail={undefined} desktop {...viewProps} />);

    const archive = await screen.findByRole('button', { name: 'Archive workspace' });
    fireEvent.click(archive);

    await waitFor(() => expect(mocks.archiveWorkspace).toHaveBeenCalledWith(summary));
    expect(viewProps.onChanged).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Archive workspace' })).toBeNull(),
    );
    confirm.mockRestore();
  });

  it('requires a second confirmation before discarding ignored worktree files', async () => {
    mocks.workingTreeDiff.mockClear();
    mocks.archiveWorkspace.mockClear();
    mocks.workingTreeDiff.mockResolvedValue({ patch: '', truncated: false, workspace });
    mocks.archiveWorkspace
      .mockRejectedValueOnce(
        new ApiError(
          'Archiving removes this worktree, which discards ignored files: node_modules.',
          'workspace_ignored_files',
          409,
        ),
      )
      .mockResolvedValueOnce({ workspace: { ...workspace, archived: true } });
    const summary: SessionSummary = {
      ...liveSession('idle'),
      id: 'history:ignored',
      kind: 'history',
      paneId: undefined,
    };
    const viewProps = props();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<SessionView summary={summary} detail={undefined} desktop {...viewProps} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Archive workspace' }));

    await waitFor(() => expect(mocks.archiveWorkspace).toHaveBeenNthCalledWith(2, summary, true));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[1]?.[0]).toContain('node_modules');
    confirm.mockRestore();
  });

  it('keeps the worktree when the ignored-file confirmation is declined', async () => {
    mocks.workingTreeDiff.mockClear();
    mocks.archiveWorkspace.mockClear();
    mocks.workingTreeDiff.mockResolvedValue({ patch: '', truncated: false, workspace });
    mocks.archiveWorkspace.mockRejectedValueOnce(
      new ApiError('Discards ignored files.', 'workspace_ignored_files', 409),
    );
    const summary: SessionSummary = {
      ...liveSession('idle'),
      id: 'history:cancelled',
      kind: 'history',
      paneId: undefined,
    };
    const viewProps = props();
    const confirm = vi
      .spyOn(window, 'confirm')
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false);
    render(<SessionView summary={summary} detail={undefined} desktop {...viewProps} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Archive workspace' }));

    await waitFor(() => expect(mocks.archiveWorkspace).toHaveBeenCalledTimes(1));
    expect(viewProps.onChanged).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('requires a second confirmation before discarding unmerged commits', async () => {
    mocks.deleteSession.mockClear();
    mocks.deleteSession
      .mockRejectedValueOnce(new ApiError('Unmerged commits.', 'unmerged_session_changes', 409))
      .mockResolvedValueOnce({ ok: true });
    const summary: SessionSummary = {
      ...liveSession('idle'),
      id: 'history:delete',
      kind: 'history',
      paneId: undefined,
    };
    const viewProps = props();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<SessionView summary={summary} detail={undefined} desktop {...viewProps} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete session' }));

    await waitFor(() => expect(viewProps.onClosed).toHaveBeenCalledOnce());
    expect(mocks.deleteSession).toHaveBeenNthCalledWith(1, summary, false);
    expect(mocks.deleteSession).toHaveBeenNthCalledWith(2, summary, true);
    expect(confirm).toHaveBeenCalledTimes(2);
    confirm.mockRestore();
  });

  it('explains why a legacy shared-checkout diff is unavailable', async () => {
    mocks.workingTreeDiff.mockClear();
    mocks.workingTreeDiff.mockRejectedValue(
      new ApiError('No managed workspace.', 'session_diff_unavailable', 409),
    );
    render(<SessionView summary={liveSession('idle')} detail={undefined} desktop {...props()} />);

    expect(await screen.findByText('No managed workspace.')).toBeTruthy();
    expect(screen.getByText(/Close and resume this session/)).toBeTruthy();
  });
});

describe('SessionView rename', () => {
  it('renames a live session from the header dialog', async () => {
    mocks.rename.mockClear();
    mocks.rename.mockResolvedValue({ ok: true });
    const summary = liveSession('idle');
    const viewProps = props();
    render(<SessionView summary={summary} detail={undefined} {...viewProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'Rename session' }));
    const dialog = screen.getByRole('dialog', { name: 'Rename session' });
    const input = within(dialog).getByLabelText('Session name') as HTMLInputElement;
    expect(input.value).toBe('Draft test');
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: '  New name  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save name' }));

    await waitFor(() => expect(mocks.rename).toHaveBeenCalledWith(summary, 'New name'));
    expect(viewProps.onChanged).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('disables renaming while Pi is blocked or unresolved', () => {
    const { rerender } = render(
      <SessionView summary={liveSession('blocked')} detail={undefined} {...props()} />,
    );
    expect(screen.getByRole('button', { name: 'Rename session' }).hasAttribute('disabled')).toBe(
      true,
    );

    rerender(<SessionView summary={liveSession('unknown')} detail={undefined} {...props()} />);
    expect(screen.getByRole('button', { name: 'Rename session' }).hasAttribute('disabled')).toBe(
      true,
    );
  });
});

describe('SessionView close confirmation', () => {
  it('ends the session only after confirmation in the app dialog', async () => {
    mocks.close.mockClear();
    mocks.close.mockResolvedValue(undefined);
    const summary = liveSession('idle');
    const viewProps = props();
    render(<SessionView summary={summary} detail={undefined} {...viewProps} />);

    fireEvent.click(screen.getByRole('button', { name: 'End session' }));

    const dialog = screen.getByRole('dialog', { name: 'End session?' });
    expect(
      within(dialog).getByText('This terminates “Draft test” and its Herdr Core pane.'),
    ).toBeTruthy();
    expect(mocks.close).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'End session' }));

    await waitFor(() => expect(mocks.close).toHaveBeenCalledWith(summary));
    expect(viewProps.onClosed).toHaveBeenCalledOnce();
    expect(viewProps.onChanged).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('dismisses the dialog with Escape without ending the session', () => {
    mocks.close.mockClear();
    render(<SessionView summary={liveSession('idle')} detail={undefined} {...props()} />);

    const trigger = screen.getByRole('button', { name: 'End session' });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: 'End session?' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(mocks.close).not.toHaveBeenCalled();
  });
});

describe('SessionView terminal fallback', () => {
  it('replaces the transcript in the message area', () => {
    const summary = liveSession('idle');
    const detail: SessionDetail = {
      summary,
      items: [],
      stats: {
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          totalTokens: 0,
          cost: 0,
        },
      },
      approval: {
        text: 'Terminal output',
        truncated: false,
        revision: 1,
      },
    };

    render(<SessionView summary={summary} detail={detail} {...props()} />);

    const fallback = screen.getByRole('region', { name: 'Approval or question dialog' });
    expect(fallback.parentElement?.classList.contains('conversation-container')).toBe(true);
    expect(screen.getByText('Terminal fallback')).toBeTruthy();
    expect(screen.getByText('Terminal output')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Session transcript' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Enter' })).toBeTruthy();
  });
});

describe('SessionView composer', () => {
  it('stops from the composer and keeps only the End Session header action', async () => {
    mocks.stop.mockClear();
    mocks.stop.mockResolvedValue(undefined);
    const summary = liveSession('working');
    render(<SessionView summary={summary} detail={undefined} {...props()} />);

    expect(screen.getAllByRole('button', { name: 'Stop current turn' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'End session' }).textContent).toContain(
      'End Session',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop current turn' }));

    await waitFor(() => expect(mocks.stop).toHaveBeenCalledWith(summary));
  });

  it('submits with Enter when prompting is allowed', async () => {
    mocks.prompt.mockClear();
    mocks.prompt.mockResolvedValue(undefined);
    const summary = liveSession('idle');
    render(<SessionView summary={summary} detail={undefined} {...props()} />);
    const input = screen.getByRole('textbox', { name: 'Message Pi' });

    fireEvent.change(input, { target: { value: 'Keyboard prompt' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(mocks.prompt).toHaveBeenCalledWith(summary, 'Keyboard prompt', []));
  });

  it('prevents Enter from sending or adding a newline while drafting', () => {
    mocks.prompt.mockClear();
    render(<SessionView summary={liveSession('working')} detail={undefined} {...props()} />);
    const input = screen.getByRole('textbox', { name: 'Message Pi' }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Draft only' } });

    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
    expect(input.value).toBe('Draft only');
    expect(mocks.prompt).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })).toBe(true);
  });

  it('allows another prompt after an error', async () => {
    mocks.prompt.mockClear();
    mocks.prompt.mockResolvedValue(undefined);
    const summary = liveSession('error');
    const viewProps = props();
    render(<SessionView summary={summary} detail={undefined} {...viewProps} />);
    const input = screen.getByRole('textbox', { name: 'Message Pi' });

    fireEvent.change(input, { target: { value: 'Try again' } });
    const send = screen.getByRole('button', { name: 'Send prompt' }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);

    await waitFor(() => expect(mocks.prompt).toHaveBeenCalledWith(summary, 'Try again', []));
  });

  it('keeps prompting enabled while detached subagents are working', async () => {
    mocks.prompt.mockClear();
    mocks.prompt.mockResolvedValue(undefined);
    const summary = { ...liveSession('idle'), asyncRuns: { active: 1 } };
    render(<SessionView summary={summary} detail={undefined} {...props()} />);
    const input = screen.getByRole('textbox', { name: 'Message Pi' });

    fireEvent.change(input, { target: { value: 'Keep going' } });
    const send = screen.getByRole('button', { name: 'Send prompt' }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);

    await waitFor(() => expect(mocks.prompt).toHaveBeenCalledWith(summary, 'Keep going', []));
  });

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
    expect(
      (screen.getByRole('button', { name: 'Stop current turn' }) as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(mocks.prompt).not.toHaveBeenCalled();

    const doneSummary = liveSession('done');
    rerender(<SessionView summary={doneSummary} detail={undefined} {...viewProps} />);
    expect(input.value).toBe('Next task');
    const send = screen.getByRole('button', { name: 'Send prompt' }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);

    await waitFor(() => expect(mocks.prompt).toHaveBeenCalledWith(doneSummary, 'Next task', []));
  });
});

describe('SessionView commands', () => {
  const commandList = [
    {
      name: 'thinking',
      description: 'Set the reasoning effort level',
      argumentHint: '<level>',
      source: 'builtin' as const,
      policy: 'run' as const,
    },
    {
      name: 'compact',
      description: 'Compact the session context into a summary',
      argumentHint: '[instructions]',
      source: 'builtin' as const,
      policy: 'confirm' as const,
      confirmation: 'Pi replaces the active model context with a summary.',
    },
  ];

  it('runs a safe typed command without sending it as a plain prompt', async () => {
    mocks.prompt.mockClear();
    mocks.runCommand.mockClear().mockResolvedValue({ ok: true });
    mocks.commands.mockResolvedValue({ commands: commandList });
    const summary = liveSession('idle');
    const onChanged = vi.fn().mockResolvedValue(undefined);
    render(<SessionView summary={summary} detail={undefined} {...props()} onChanged={onChanged} />);

    const input = screen.getByRole('textbox', { name: 'Message Pi' });
    fireEvent.change(input, { target: { value: '/thinking high' } });
    await screen.findByText('/thinking');
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() =>
      expect(mocks.runCommand).toHaveBeenCalledWith(summary, {
        name: 'thinking',
        argument: 'high',
      }),
    );
    expect(mocks.prompt).not.toHaveBeenCalled();
    await waitFor(() => expect((input as HTMLTextAreaElement).value).toBe(''));
  });

  it('confirms a risky command before sending it', async () => {
    mocks.runCommand.mockClear().mockResolvedValue({ ok: true });
    mocks.commands.mockResolvedValue({ commands: commandList });
    const summary = liveSession('idle');
    const onChanged = vi.fn().mockResolvedValue(undefined);
    render(<SessionView summary={summary} detail={undefined} {...props()} onChanged={onChanged} />);

    const input = screen.getByRole('textbox', { name: 'Message Pi' });
    fireEvent.change(input, { target: { value: '/compact focus' } });
    await screen.findByText('/compact');
    fireEvent.keyDown(input, { key: 'Enter' });

    const dialog = await screen.findByRole('dialog', { name: 'Run /compact?' });
    expect(
      within(dialog).getByText('Pi replaces the active model context with a summary.'),
    ).toBeTruthy();
    expect(mocks.runCommand).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Run /compact' }));

    await waitFor(() =>
      expect(mocks.runCommand).toHaveBeenCalledWith(summary, {
        name: 'compact',
        argument: 'focus',
        confirm: true,
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Run /compact?' })).toBeNull());
    expect(onChanged).toHaveBeenCalled();
  });
});

describe('SessionView header', () => {
  it('shows the repository name instead of the working directory path', () => {
    const summary = { ...liveSession('idle'), repositoryName: 'hurrdurr' };
    render(<SessionView summary={summary} detail={undefined} {...props()} />);

    expect(screen.getByText('hurrdurr')).toBeTruthy();
    expect(screen.queryByText('/tmp/project')).toBeNull();
  });

  it('uses the matching project name when the summary has no repository name', () => {
    const summary = { ...liveSession('idle'), cwd: '/tmp/projects/alpha/packages/app' };
    render(
      <SessionView
        summary={summary}
        detail={undefined}
        projects={[{ name: 'alpha', path: '/tmp/projects/alpha' }]}
        {...props()}
      />,
    );

    expect(screen.getByText('alpha')).toBeTruthy();
    expect(screen.queryByText(/\/tmp\/projects/)).toBeNull();
  });

  it('falls back to the working directory basename', () => {
    const summary = { ...liveSession('idle'), cwd: '/tmp/elsewhere/beta' };
    render(<SessionView summary={summary} detail={undefined} {...props()} />);

    expect(screen.getByText('beta')).toBeTruthy();
  });
});
