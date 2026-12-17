// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { MessageItem, ToolItem, TranscriptItem } from '../shared/types';
import { SubagentPanel } from './SubagentPanel';

function makeTool(args: Record<string, unknown>, overrides: Partial<ToolItem> = {}): ToolItem {
  return {
    id: 'tool-subagent',
    type: 'tool',
    callId: 'call-subagent',
    name: 'subagent',
    arguments: args,
    timestamp: 1,
    status: 'running',
    ...overrides,
  };
}

function asyncLaunch(
  args: Record<string, unknown> = { agent: 'Explore', task: 'Inspect the UI' },
  run = 'run-1',
): ToolItem {
  return makeTool(args, {
    status: 'completed',
    result: [{ type: 'text', text: `Async: Explore [${run}]\n\nDetached. Return control now.` }],
    details: { mode: 'single', asyncId: run, runId: run, results: [] },
  });
}

function completion(
  run: string,
  status = 'completed',
  extra: Record<string, unknown> = {},
): MessageItem {
  return {
    id: `notice-${run}-${status}`,
    type: 'message',
    role: 'custom',
    customType: 'subagent-notify',
    content: [{ type: 'text', text: `Background task ${status}: **Explore**` }],
    timestamp: 2,
    details: {
      runs: [{ runId: run, agent: 'Explore', status, ...extra }],
    },
  };
}

function togglePanel(): void {
  fireEvent.click(screen.getByRole('button', { name: /^Subagents/ }));
}

/** The panel is collapsed by default, so detail assertions expand it first. */
function renderExpanded(items: TranscriptItem[]) {
  const view = render(<SubagentPanel items={items} />);
  togglePanel();
  return view;
}

afterEach(() => cleanup());

describe('SubagentPanel', () => {
  it('renders nothing without a subagent launch', () => {
    const { container } = render(
      <SubagentPanel
        items={[
          makeTool(
            { action: 'status', id: 'run-1' },
            { status: 'completed', result: [{ type: 'text', text: 'Run: run-1' }] },
          ),
        ]}
      />,
    );

    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole('region', { name: 'Subagent progress' })).toBeNull();
  });

  it('collapses to just the header until the header is pressed', () => {
    render(<SubagentPanel items={[asyncLaunch()]} />);

    const toggle = screen.getByRole('button', { name: /^Subagents/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(within(toggle).getByText('1 running')).toBeDefined();
    expect(screen.queryByRole('list', { name: 'Subagent list' })).toBeNull();
    expect(screen.queryByRole('img', { name: 'Running' })).toBeNull();

    togglePanel();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('list', { name: 'Subagent list' })).toBeDefined();
    expect(screen.getByText('Explore', { selector: '.task-panel-subject' })).toBeDefined();
    expect(screen.getByRole('img', { name: 'Running' })).toBeDefined();

    togglePanel();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('list', { name: 'Subagent list' })).toBeNull();
  });

  it('keeps a detached subagent running after the launch tool call completes', () => {
    renderExpanded([asyncLaunch()]);

    const panel = screen.getByRole('region', { name: 'Subagent progress' });
    expect(within(panel).getByText('Explore', { selector: '.task-panel-subject' })).toBeDefined();
    expect(within(panel).getByRole('img', { name: 'Running' })).toBeDefined();
    expect(within(panel).getByText('1 running')).toBeDefined();
    expect(within(panel).getByText('(Explore)')).toBeDefined();
  });

  it('marks a synchronous completed tool call as completed', () => {
    renderExpanded([
      makeTool(
        { agent: 'Explore', task: 'Inspect the UI' },
        {
          status: 'completed',
          result: [{ type: 'text', text: 'Renderer findings' }],
          details: { mode: 'single', runId: 'run-1', results: [] },
        },
      ),
    ]);

    expect(screen.getByRole('img', { name: 'Completed' })).toBeDefined();
    expect(screen.getByText('1 completed')).toBeDefined();
  });

  it('reconciles a hidden async completion notice with its launch', () => {
    const { rerender } = renderExpanded([asyncLaunch()]);
    rerender(<SubagentPanel items={[asyncLaunch(), completion('run-1')]} />);

    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Explore')).toBeDefined();
    expect(screen.getByRole('img', { name: 'Completed' })).toBeDefined();
    expect(screen.queryByRole('img', { name: 'Running' })).toBeNull();
  });

  it('shows parallel children and preserves their individual terminal states', () => {
    const launch = asyncLaunch(
      {
        workflow: 'parallel',
        args: {
          tasks: [
            { key: 'scan', agent: 'scout', label: 'Map auth flow', task: 'Scan auth' },
            { key: 'review', agent: 'reviewer', label: 'Review auth', task: 'Review auth' },
          ],
        },
      },
      'workflow-1',
    );
    const notice = completion('workflow-1', 'completed', {
      childRuns: [
        { runId: 'child-1', workflowKey: 'scan', agent: 'scout', status: 'completed' },
        { runId: 'child-2', workflowKey: 'review', agent: 'reviewer', status: 'failed' },
      ],
    });

    renderExpanded([launch, notice]);

    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('Map auth flow')).toBeDefined();
    expect(screen.getByText('Review auth')).toBeDefined();
    expect(screen.getByText('scout', { selector: '.subagent-panel-type' })).toBeDefined();
    expect(screen.getByText('reviewer', { selector: '.subagent-panel-type' })).toBeDefined();
    expect(screen.getByRole('img', { name: 'Completed' })).toBeDefined();
    expect(screen.getByRole('img', { name: 'Failed' })).toBeDefined();
    expect(screen.getByText('1 completed · 1 failed')).toBeDefined();
  });

  it('advances individual scripted-workflow children from incremental notices', () => {
    const launch = makeTool(
      { workflow: true },
      {
        status: 'completed',
        result: [{ type: 'text', text: 'Async workflow [workflow-1]' }],
        details: {
          mode: 'workflow',
          asyncId: 'workflow-1',
          workflowChildren: {
            children: [
              { childId: 'scan', agent: 'scout', state: 'running' },
              { childId: 'review', agent: 'reviewer', state: 'running' },
            ],
          },
        },
      },
    );
    const childNotice: MessageItem = {
      id: 'child-complete',
      type: 'message',
      role: 'custom',
      customType: 'subagent-incremental-child-notify',
      content: [
        {
          type: 'text',
          text: 'Workflow child completed: **scan**\nWorkflow run: workflow-1\nChild run: child-1\nStatus: workflow still running',
        },
      ],
      timestamp: 2,
      details: { childKey: 'scan', outcome: 'completed' },
    };

    renderExpanded([launch, childNotice]);

    expect(screen.getByRole('img', { name: 'Completed' })).toBeDefined();
    expect(screen.getByRole('img', { name: 'Running' })).toBeDefined();
    expect(screen.getByText('1 running · 1 completed')).toBeDefined();
  });

  it('recovers terminal runs from notices when their launch is outside the active branch', () => {
    renderExpanded([completion('run-old', 'paused')]);

    expect(screen.getByText('Explore')).toBeDefined();
    expect(screen.getByRole('img', { name: 'Paused' })).toBeDefined();
    expect(screen.getByText('1 paused')).toBeDefined();
  });

  it('shows the delegated task next to the agent', () => {
    renderExpanded([
      asyncLaunch({ agent: 'Explore', task: 'Inspect the subagent panel internals' }),
    ]);

    expect(
      screen.getByText('Inspect the subagent panel internals', {
        selector: '.subagent-panel-task',
      }),
    ).toBeDefined();
  });

  it('expands an in-progress subagent to show its full prompt', () => {
    const longPrompt =
      'Inspect every renderer entry point and report the exact parent/child wiring, including any cases where the delegated prompt is longer than the single-line preview so the row has more text than it can display in the collapsed panel.';
    const { container } = renderExpanded([asyncLaunch({ agent: 'Explore', task: longPrompt })]);

    expect(container.querySelector('.subagent-prompt-text')).toBeNull();
    const collapseTarget = screen.getByText(/^Inspect every renderer entry point/, {
      selector: '.subagent-panel-task',
    });
    expect(collapseTarget.textContent?.endsWith('…')).toBe(true);

    const toggle = screen.getByRole('button', { name: /^Show prompt for Explore: running$/ });
    fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.subagent-prompt-text')?.textContent).toBe(longPrompt);
    expect(screen.getByRole('button', { name: /^Hide prompt for Explore: running$/ })).toBe(toggle);
  });

  it('summarizes the fleet with running agents and elapsed time', () => {
    const launch = makeTool(
      { agent: 'reviewer', task: 'Audit the server' },
      { status: 'completed', details: { mode: 'single', runId: 'run-1' }, timestamp: 0 },
    );
    const notice: MessageItem = {
      ...completion('run-1'),
      timestamp: 60_000,
      details: {
        runs: [{ runId: 'run-1', agent: 'reviewer', status: 'completed', durationMs: 60_000 }],
      },
    };

    renderExpanded([launch, notice]);

    expect(screen.getByText('1 completed')).toBeDefined();
    expect(screen.getByText('· 1m')).toBeDefined();
  });

  it('keeps keyless parallel tasks aligned with their numbered completion notices', () => {
    const launch = asyncLaunch(
      {
        workflow: 'parallel',
        async: true,
        args: {
          tasks: [
            { agent: 'reviewer', task: 'Audit the server' },
            { agent: 'reviewer', task: 'Audit the client' },
            { agent: 'reviewer', task: 'Audit the tests' },
          ],
        },
      },
      'workflow-1',
    );
    const childNotice: MessageItem = {
      id: 'child-complete',
      type: 'message',
      role: 'custom',
      customType: 'subagent-incremental-child-notify',
      content: [
        {
          type: 'text',
          text: 'Workflow child completed: **task-3**\nWorkflow run: workflow-1\nChild run: child-3\nStatus: workflow still running',
        },
      ],
      timestamp: 2,
      details: { childKey: 'task-3', outcome: 'completed' },
    };

    renderExpanded([launch, childNotice]);

    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText('2 running · 1 completed')).toBeDefined();
    expect(screen.queryByText('task-3', { selector: '.task-panel-subject' })).toBeNull();
  });

  it('reveals the reported result and hides notice metadata', () => {
    const notice: MessageItem = {
      id: 'notice-result',
      type: 'message',
      role: 'custom',
      customType: 'subagent-notify',
      content: [
        {
          type: 'text',
          text: [
            'Background task completed: **Explore**',
            '',
            'The renderer entry point is src/client/main.tsx.',
            '',
            'Session file: /home/pi/sessions/abc.jsonl',
            '',
            'Parent action: Resume the parent task.',
          ].join('\n'),
        },
      ],
      timestamp: 5,
      details: {
        runs: [{ runId: 'run-1', agent: 'Explore', status: 'completed', durationMs: 42_000 }],
      },
    };

    renderExpanded([asyncLaunch(), notice]);

    expect(screen.queryByText(/renderer entry point/)).toBeNull();

    // The whole row is the disclosure target, not just the marker.
    fireEvent.click(screen.getByText('Explore', { selector: '.task-panel-subject' }));

    expect(screen.getByText(/renderer entry point is/)).toBeDefined();
    expect(screen.queryByText(/Parent action/)).toBeNull();
    expect(screen.queryByText(/Session file/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /^Hide result from Explore/ }));
    expect(screen.queryByText(/renderer entry point is/)).toBeNull();
  });

  it('attaches child previews and artifacts from a workflow completion', () => {
    const launch = asyncLaunch(
      {
        workflow: 'parallel',
        async: true,
        args: {
          tasks: [
            { key: 'task-1', agent: 'reviewer', task: 'Audit the server' },
            { key: 'task-2', agent: 'scout', task: 'Map the client' },
          ],
        },
      },
      'workflow-1',
    );
    const notice: MessageItem = {
      id: 'notice-workflow',
      type: 'message',
      role: 'custom',
      customType: 'subagent-notify',
      content: [
        {
          type: 'text',
          text: [
            'Background task completed: **workflow**',
            '',
            'Workflow completed with 2 child run(s).',
            '',
            'Child outputs:',
            '- key=task-1 run=child-1 status=completed',
            '  Saved output: unavailable',
            '  Output artifact (retention-managed): /tmp/artifacts/child-1_reviewer_output.md',
            '  Preview:',
            '    | Found a crash in file-watcher.ts',
            '- key=task-2 run=child-2 status=failed',
            '  Error: tests failed',
          ].join('\n'),
        },
      ],
      timestamp: 6,
      details: { runs: [{ workflowRunId: 'workflow-1', agent: 'workflow', status: 'completed' }] },
    };

    renderExpanded([launch, notice]);

    const toggles = screen.getAllByRole('button', { name: /Show result from/ });
    expect(toggles).toHaveLength(2);

    fireEvent.click(toggles[0]!);
    expect(screen.getByText(/Found a crash in file-watcher\.ts/)).toBeDefined();
    expect(screen.getByText('/tmp/artifacts/child-1_reviewer_output.md')).toBeDefined();

    fireEvent.click(screen.getAllByRole('button', { name: /Show result from/ })[0]!);
    expect(screen.getByText('tests failed')).toBeDefined();
  });
});
