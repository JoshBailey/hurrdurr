// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MessageItem, SubagentActivity, ToolItem, TranscriptItem } from '../shared/types';
import { SubagentPanel } from './SubagentPanel';
import { SubagentStatusIcon } from './SubagentStatusIcon';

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
function renderExpanded(items: TranscriptItem[], activity?: SubagentActivity) {
  const view = render(<SubagentPanel items={items} activity={activity} />);
  togglePanel();
  return view;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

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

  it('shows a paused row its prompt and never renders a result or receives a grouped report', () => {
    const launch = asyncLaunch(
      { agent: 'paused-worker', task: 'Resume the paused delegated task' },
      'run-paused',
    );
    const completed = asyncLaunch(
      { agent: 'done-worker', task: 'Finish the sibling task' },
      'run-done',
    );
    const earlierReport: MessageItem = {
      id: 'notice-paused-earlier',
      type: 'message',
      role: 'custom',
      customType: 'subagent-notify',
      content: [
        {
          type: 'text',
          text: 'Background task completed: **paused-worker**\n\nEarlier notice report.',
        },
      ],
      timestamp: 2,
      details: { runs: [{ runId: 'run-paused', agent: 'paused-worker', status: 'completed' }] },
    };
    const groupedNotice: MessageItem = {
      id: 'notice-paused-grouped',
      type: 'message',
      role: 'custom',
      customType: 'subagent-notify',
      content: [
        {
          type: 'text',
          text: 'Background tasks paused: **paused-worker**\n\nGrouped completion report.',
        },
      ],
      timestamp: 3,
      details: {
        runs: [
          { runId: 'run-paused', agent: 'paused-worker', status: 'paused' },
          { runId: 'run-done', agent: 'done-worker', status: 'completed' },
        ],
      },
    };
    const activity: SubagentActivity = {
      runs: [{ runId: 'run-paused', state: 'paused', observed: 'reported', steps: [] }],
      artifacts: {
        'run-paused': { text: 'Paused artifact body', truncated: false, bytes: 19 },
      },
      structuredOutputs: {
        'run-paused': JSON.stringify({ verdict: 'ok', summary: 'Paused structured summary' }),
      },
    };

    renderExpanded([launch, completed, earlierReport, groupedNotice], activity);

    expect(screen.getByText('1 completed · 1 paused')).toBeDefined();
    const pausedRow = screen
      .getByText('paused-worker', { selector: '.task-panel-subject' })
      .closest('li');
    expect(pausedRow).toBeTruthy();
    expect(
      within(pausedRow!).getByRole('button', { name: /^Show prompt for paused-worker: paused$/ }),
    ).toBeTruthy();
    expect(within(pausedRow!).queryByRole('button', { name: /result from/ })).toBeNull();
    fireEvent.click(
      within(pausedRow!).getByRole('button', { name: /^Show prompt for paused-worker: paused$/ }),
    );
    expect(pausedRow!.querySelector('.subagent-prompt-text')?.textContent).toBe(
      'Resume the paused delegated task',
    );
    expect(pausedRow!.querySelector('.subagent-report')).toBeNull();
    expect(screen.queryByText(/Earlier notice report/)).toBeNull();
    expect(screen.queryByText(/Grouped completion report/)).toBeNull();
    expect(screen.queryByText(/Paused artifact body/)).toBeNull();
    expect(screen.queryByText(/Paused structured summary/)).toBeNull();

    const completedRow = screen
      .getByText('done-worker', { selector: '.task-panel-subject' })
      .closest('li');
    expect(completedRow).toBeTruthy();
    fireEvent.click(
      within(completedRow!).getByRole('button', {
        name: /^Show result from done-worker: completed$/,
      }),
    );
    expect(screen.getByText('Grouped completion report.')).toBeDefined();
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

  it('gives each task in a tasks fan-out its own prompt instead of the shared request', () => {
    const launch = asyncLaunch(
      {
        task: 'Audit the release branch',
        tasks: [
          {
            agent: 'scout',
            label: 'Map server routes',
            task: 'Map every server route and report gaps.',
          },
          {
            agent: 'reviewer',
            label: 'Review client state',
            task: 'Review client state handling for races.',
          },
        ],
      },
      'workflow-1',
    );

    renderExpanded([launch]);

    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('2 running')).toBeDefined();
    expect(
      screen.getByText('Map every server route and report gaps.', {
        selector: '.subagent-panel-task',
      }),
    ).toBeDefined();
    expect(
      screen.getByText('Review client state handling for races.', {
        selector: '.subagent-panel-task',
      }),
    ).toBeDefined();
    expect(screen.queryByText(/Audit the release branch/)).toBeNull();

    const row = screen
      .getByText('Map server routes', { selector: '.task-panel-subject' })
      .closest('li');
    fireEvent.click(
      within(row!).getByRole('button', { name: /^Show prompt for Map server routes: running$/ }),
    );
    expect(row!.querySelector('.subagent-prompt-text')?.textContent).toBe(
      'Map every server route and report gaps.',
    );
  });

  it('renders task rows for a tasks fan-out even without a top-level task', () => {
    const launch = asyncLaunch(
      {
        tasks: [
          { agent: 'scout', label: 'Map server routes', task: 'Map every server route.' },
          {
            agent: 'reviewer',
            label: 'Review client state',
            task: 'Review client state handling.',
          },
        ],
      },
      'workflow-1',
    );

    renderExpanded([launch]);

    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('2 running')).toBeDefined();
    expect(
      screen.getByText('Map every server route.', { selector: '.subagent-panel-task' }),
    ).toBeDefined();
    expect(
      screen.getByText('Review client state handling.', { selector: '.subagent-panel-task' }),
    ).toBeDefined();

    const row = screen
      .getByText('Map server routes', { selector: '.task-panel-subject' })
      .closest('li');
    fireEvent.click(
      within(row!).getByRole('button', { name: /^Show prompt for Map server routes: running$/ }),
    );
    expect(row!.querySelector('.subagent-prompt-text')?.textContent).toBe(
      'Map every server route.',
    );
  });

  it('renders chain step rows without a top-level task', () => {
    const launch = asyncLaunch(
      {
        chain: [
          { agent: 'scout', task: 'Locate hotspots.' },
          { agent: 'worker', task: 'Implement fixes from {previous}.' },
        ],
      },
      'workflow-1',
    );

    renderExpanded([launch]);

    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('2 running')).toBeDefined();
    expect(
      screen.getByText('Locate hotspots.', { selector: '.subagent-panel-task' }),
    ).toBeDefined();
    expect(
      screen.getByText('Implement fixes from {previous}.', { selector: '.subagent-panel-task' }),
    ).toBeDefined();

    const scoutRow = screen.getByText('scout', { selector: '.task-panel-subject' }).closest('li');
    fireEvent.click(
      within(scoutRow!).getByRole('button', { name: /^Show prompt for scout: running$/ }),
    );
    expect(scoutRow!.querySelector('.subagent-prompt-text')?.textContent).toBe('Locate hotspots.');

    const workerRow = screen.getByText('worker', { selector: '.task-panel-subject' }).closest('li');
    fireEvent.click(
      within(workerRow!).getByRole('button', { name: /^Show prompt for worker: running$/ }),
    );
    expect(workerRow!.querySelector('.subagent-prompt-text')?.textContent).toBe(
      'Implement fixes from {previous}.',
    );
  });

  it('keeps header counts aligned with task rows and expands a queued child with its prompt', () => {
    const launch = asyncLaunch(
      {
        task: 'Audit the release branch',
        tasks: [
          { agent: 'scout', label: 'Map server routes', task: 'Map every server route.' },
          { agent: 'scout', label: 'Map client routes', task: 'Map every client route.' },
          { agent: 'reviewer', label: 'Review tests', task: 'Review the test suite.' },
        ],
      },
      'workflow-1',
    );
    const activity: SubagentActivity = {
      runs: [
        {
          runId: 'workflow-1',
          state: 'running',
          observed: 'reported',
          startedAt: 100,
          currentStep: 0,
          steps: [
            {
              key: 'task-1',
              label: 'Map server routes',
              agent: 'scout',
              state: 'running',
              currentTool: 'grep',
            },
            {
              key: 'task-2',
              label: 'Map client routes',
              agent: 'scout',
              state: 'running',
              currentTool: 'read',
            },
            { key: 'task-3', label: 'Review tests', agent: 'reviewer', state: 'queued' },
          ],
        },
      ],
    };

    renderExpanded([launch], activity);

    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText('2 running \u00b7 1 queued')).toBeDefined();
    const row = screen.getByText('Review tests', { selector: '.task-panel-subject' }).closest('li');
    expect(within(row!).getByRole('img', { name: 'Queued' })).toBeTruthy();
    fireEvent.click(
      within(row!).getByRole('button', { name: /^Show prompt for Review tests: queued$/ }),
    );
    expect(row!.querySelector('.subagent-prompt-text')?.textContent).toBe('Review the test suite.');
  });

  it('keys chain steps and nested parallel items so activity, workflow children and notices merge once', () => {
    const launch = makeTool(
      {
        task: 'Ship the fix',
        chain: [
          { agent: 'scout', task: 'Locate the hotspots in the release branch.' },
          {
            parallel: [
              { agent: 'tester', task: 'Run the regression suite.' },
              { agent: 'reviewer', task: 'Check the docs.' },
            ],
          },
          { agent: 'worker', task: 'Implement the fix.' },
        ],
      },
      {
        status: 'completed',
        result: [{ type: 'text', text: 'Async workflow [workflow-1]' }],
        details: {
          mode: 'workflow',
          asyncId: 'workflow-1',
          workflowChildren: {
            children: [
              { childId: 'step-1', agent: 'scout', state: 'running' },
              { childId: 'step-2-1', agent: 'tester', state: 'running' },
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
          text: 'Workflow child completed: **step-3**\nWorkflow run: workflow-1\nChild run: child-4\nStatus: workflow still running',
        },
      ],
      timestamp: 2,
      details: { childKey: 'step-3', outcome: 'completed' },
    };
    const activity: SubagentActivity = {
      runs: [
        {
          runId: 'workflow-1',
          state: 'running',
          observed: 'reported',
          startedAt: 100,
          currentStep: 1,
          steps: [
            { key: 'step-1', label: 'Locate hotspots', agent: 'scout', state: 'completed' },
            {
              key: 'step-2-1',
              label: 'Run regression suite',
              agent: 'tester',
              state: 'running',
              currentTool: 'bash',
            },
            {
              key: 'step-2-2',
              label: 'Check docs',
              agent: 'reviewer',
              state: 'running',
              currentTool: 'read',
            },
          ],
        },
      ],
    };

    renderExpanded([launch, childNotice], activity);

    expect(screen.getAllByRole('listitem')).toHaveLength(4);
    expect(screen.getByText('2 running \u00b7 2 completed')).toBeDefined();
    const testerRow = screen.getByText('tester', { selector: '.task-panel-subject' }).closest('li');
    expect(within(testerRow!).getByRole('img', { name: 'Running' })).toBeTruthy();
    fireEvent.click(
      within(testerRow!).getByRole('button', { name: /^Show prompt for tester: running$/ }),
    );
    expect(testerRow!.querySelector('.subagent-prompt-text')?.textContent).toBe(
      'Run the regression suite.',
    );
    expect(screen.getByText('worker', { selector: '.task-panel-subject' })).toBeDefined();
  });

  it('expands the {task} placeholder with the original request and leaves {previous} visible', () => {
    const launch = asyncLaunch(
      {
        task: 'Ship the fix',
        chain: [
          { agent: 'scout', task: 'Locate {task} hotspots.' },
          { agent: 'worker', task: 'Implement {task} fixes from {previous}.' },
        ],
      },
      'workflow-1',
    );

    renderExpanded([launch]);

    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    const scoutRow = screen.getByText('scout', { selector: '.task-panel-subject' }).closest('li');
    fireEvent.click(
      within(scoutRow!).getByRole('button', { name: /^Show prompt for scout: running$/ }),
    );
    expect(scoutRow!.querySelector('.subagent-prompt-text')?.textContent).toBe(
      'Locate Ship the fix hotspots.',
    );

    const workerRow = screen.getByText('worker', { selector: '.task-panel-subject' }).closest('li');
    fireEvent.click(
      within(workerRow!).getByRole('button', { name: /^Show prompt for worker: running$/ }),
    );
    expect(workerRow!.querySelector('.subagent-prompt-text')?.textContent).toBe(
      'Implement Ship the fix fixes from {previous}.',
    );
  });

  it('falls back to the parent run prompt when a child has no prompt of its own', () => {
    const launch = makeTool(
      { workflow: true, task: 'Inspect the UI end to end' },
      {
        status: 'completed',
        result: [{ type: 'text', text: 'Async workflow [workflow-1]' }],
        details: { mode: 'workflow', asyncId: 'workflow-1' },
      },
    );
    const activity: SubagentActivity = {
      runs: [
        {
          runId: 'workflow-1',
          state: 'running',
          observed: 'reported',
          startedAt: 100,
          steps: [{ key: 'scan', label: 'Scan files', agent: 'scout', state: 'running' }],
        },
      ],
    };

    renderExpanded([launch], activity);

    const row = screen.getByText('Scan files', { selector: '.task-panel-subject' }).closest('li');
    fireEvent.click(
      within(row!).getByRole('button', { name: /^Show prompt for Scan files: running$/ }),
    );
    expect(row!.querySelector('.subagent-prompt-text')?.textContent).toBe(
      'Inspect the UI end to end',
    );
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

  it('merges authoritative step progress into the header and rows', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:20.000Z'));
    const activity: SubagentActivity = {
      runs: [
        {
          runId: 'run-1',
          state: 'running',
          observed: 'reported',
          startedAt: Date.parse('2026-01-01T00:00:00.000Z'),
          lastActivityAt: Date.parse('2026-01-01T00:00:08.000Z'),
          currentStep: 2,
          currentTool: 'bash',
          steps: [
            {
              key: 'scan',
              label: 'Scan files',
              agent: 'scout',
              state: 'completed',
              durationMs: 300,
            },
            {
              key: 'check',
              label: 'Check types',
              agent: 'worker',
              state: 'completed',
              durationMs: 500,
            },
            {
              key: 'test',
              label: 'Run tests',
              agent: 'worker',
              state: 'running',
              currentTool: 'bash',
              startedAt: Date.parse('2026-01-01T00:00:12.000Z'),
              durationMs: 8000,
            },
          ],
        },
      ],
    };

    render(
      <SubagentPanel
        items={[asyncLaunch({ agent: 'Explore', task: 'Inspect the UI' })]}
        activity={activity}
      />,
    );

    const header = screen.getByRole('button', { name: /^Subagents/ });
    expect(within(header).getByText('Run tests')).toBeTruthy();
    expect(within(header).getByText('step 3 of 3')).toBeTruthy();

    togglePanel();
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    const runningRow = screen
      .getByText('Run tests', { selector: '.task-panel-subject' })
      .closest('li');
    expect(runningRow).toBeTruthy();
    expect(runningRow?.className).toContain('running');
    expect(within(runningRow!).getByRole('img', { name: 'Running' })).toBeTruthy();
    expect(within(runningRow!).getByText('Active')).toBeTruthy();
    expect(within(runningRow!).getByText('bash · active 12s ago')).toBeTruthy();
    expect(screen.queryByText('300ms')).toBeNull();
    expect(screen.queryByText('500ms')).toBeNull();
  });

  it('shows an accessible attention chip with its note', () => {
    const activity: SubagentActivity = {
      runs: [
        {
          runId: 'run-1',
          state: 'attention',
          observed: 'reported',
          note: 'no activity for 12m',
          steps: [],
        },
      ],
    };

    render(<SubagentPanel items={[asyncLaunch()]} activity={activity} />);

    const label = screen.getByText('Needs attention');
    const chip = label.closest('.subagent-panel-chip');
    expect(chip).toBeTruthy();
    expect(chip?.getAttribute('aria-label')).toContain('Needs attention');
    expect(chip?.getAttribute('aria-label')).toContain('no activity for 12m');
    expect(chip?.textContent).toContain('no activity for 12m');
    expect(chip?.className).toContain('attention');
  });

  it('renders state unavailable instead of a live spinner when artifacts are gone', () => {
    const activity: SubagentActivity = {
      runs: [{ runId: 'run-1', state: 'unknown', observed: 'unavailable', steps: [] }],
    };

    const { container } = render(<SubagentPanel items={[asyncLaunch()]} activity={activity} />);
    expect(container.querySelector('.subagent-panel-elapsed')).toBeNull();

    togglePanel();
    expect(screen.getByText(/State unavailable/)).toBeTruthy();
    expect(screen.getByText(/run artifacts are gone/)).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'Running' })).toBeNull();
    expect(container.querySelector('.subagent-panel-elapsed')).toBeNull();
    const row = screen.getByText('Explore', { selector: '.task-panel-subject' }).closest('li');
    expect(row?.className).toContain('unknown');
    expect(row?.className).not.toContain('running');
  });

  it('merges a step reported by both a notice and activity into one row and shows its prompt while live', () => {
    const launch = asyncLaunch(
      {
        workflow: 'parallel',
        args: {
          tasks: [{ key: 'scan', agent: 'scout', label: 'Map auth flow', task: 'Scan auth' }],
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
          text: 'Background task completed: **workflow**\n\nThe workflow finished cleanly.',
        },
      ],
      timestamp: 3,
      details: {
        runs: [{ workflowRunId: 'workflow-1', agent: 'workflow', status: 'completed' }],
      },
    };
    const activity: SubagentActivity = {
      runs: [
        {
          runId: 'workflow-1',
          state: 'running',
          observed: 'reported',
          startedAt: 100,
          currentStep: 0,
          steps: [
            {
              key: 'scan',
              label: 'Map auth flow',
              agent: 'scout',
              state: 'running',
              currentTool: 'read',
              startedAt: 110,
            },
          ],
        },
      ],
    };

    renderExpanded([launch, notice], activity);

    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    const row = screen
      .getByText('Map auth flow', { selector: '.task-panel-subject' })
      .closest('li');
    expect(row).toBeTruthy();
    expect(within(row!).getByRole('img', { name: 'Running' })).toBeTruthy();
    expect(within(row!).queryByRole('img', { name: 'Completed' })).toBeNull();
    expect(
      within(row!).getByRole('button', { name: /^Show prompt for Map auth flow: running$/ }),
    ).toBeTruthy();
    expect(within(row!).queryByRole('button', { name: /result from/ })).toBeNull();
    fireEvent.click(within(row!).getByRole('button', { name: /^Show prompt for/ }));
    expect(row!.querySelector('.subagent-prompt-text')?.textContent).toBe('Scan auth');
    expect(screen.queryByText('The workflow finished cleanly.')).toBeNull();
  });

  it('shows a live child prompt from the activity projection and its collapsed task snippet', () => {
    const launch = makeTool(
      { workflow: true },
      {
        status: 'completed',
        result: [{ type: 'text', text: 'Async workflow [workflow-1]' }],
        details: { mode: 'workflow', asyncId: 'workflow-1' },
      },
    );
    const activity: SubagentActivity = {
      runs: [
        {
          runId: 'workflow-1',
          state: 'running',
          observed: 'reported',
          startedAt: 100,
          steps: [
            {
              key: 'scan',
              runId: 'child-1',
              label: 'Scan files',
              agent: 'scout',
              state: 'running',
            },
          ],
        },
      ],
      prompts: { 'child-1': 'Scan the repository for risky paths.' },
    };

    renderExpanded([launch], activity);

    expect(
      screen.getByText('Scan the repository for risky paths.', {
        selector: '.subagent-panel-task',
      }),
    ).toBeDefined();
    const row = screen.getByText('Scan files', { selector: '.task-panel-subject' }).closest('li');
    fireEvent.click(
      within(row!).getByRole('button', { name: /^Show prompt for Scan files: running$/ }),
    );
    expect(row!.querySelector('.subagent-prompt-text')?.textContent).toBe(
      'Scan the repository for risky paths.',
    );
  });

  it('never renders a result for a live row from a grouped notice, artifact, or structured output', () => {
    const launch = asyncLaunch(
      { agent: 'live-worker', task: 'Keep working on the live task' },
      'run-live',
    );
    const completed = asyncLaunch({ agent: 'worker', task: 'Finished task' }, 'run-done');
    const notice: MessageItem = {
      id: 'notice-group',
      type: 'message',
      role: 'custom',
      customType: 'subagent-notify',
      content: [
        {
          type: 'text',
          text: 'Background task completed: **workflow**\n\nThe group finished.',
        },
      ],
      timestamp: 3,
      details: {
        runs: [
          { runId: 'run-live', agent: 'live-worker', status: 'running' },
          { runId: 'run-done', agent: 'worker', status: 'completed' },
        ],
      },
    };
    const activity: SubagentActivity = {
      runs: [
        {
          runId: 'run-live',
          state: 'running',
          observed: 'reported',
          steps: [],
        },
      ],
      artifacts: {
        'run-live': { text: 'Stale live artifact body', truncated: false, bytes: 24 },
      },
      structuredOutputs: {
        'run-live': JSON.stringify({ verdict: 'ok', summary: 'Stale structured summary' }),
      },
    };

    renderExpanded([launch, completed, notice], activity);

    expect(screen.getByText('1 running · 1 completed')).toBeDefined();
    const liveRow = screen
      .getByText('live-worker', { selector: '.task-panel-subject' })
      .closest('li');
    expect(liveRow).toBeTruthy();
    expect(
      within(liveRow!).getByRole('button', { name: /^Show prompt for live-worker: running$/ }),
    ).toBeTruthy();
    expect(within(liveRow!).queryByRole('button', { name: /result from/ })).toBeNull();
    fireEvent.click(
      within(liveRow!).getByRole('button', { name: /^Show prompt for live-worker: running$/ }),
    );
    expect(liveRow!.querySelector('.subagent-prompt-text')?.textContent).toBe(
      'Keep working on the live task',
    );
    expect(screen.queryByText(/Stale live artifact body/)).toBeNull();
    expect(screen.queryByText(/Stale structured summary/)).toBeNull();
    expect(liveRow!.querySelector('.subagent-report')).toBeNull();

    const completedRow = screen
      .getByText('worker', { selector: '.task-panel-subject' })
      .closest('li');
    expect(completedRow).toBeTruthy();
    fireEvent.click(
      within(completedRow!).getByRole('button', { name: /^Show result from worker: completed$/ }),
    );
    expect(screen.getByText('The group finished.')).toBeDefined();
    expect(completedRow!.querySelector('.subagent-prompt')).toBeNull();
  });

  it('keeps retained artifacts visible for a state-unavailable row', () => {
    const launch = asyncLaunch({ agent: 'worker', task: 'Implement the feature' }, 'run-gone');
    const activity: SubagentActivity = {
      runs: [{ runId: 'run-gone', state: 'unknown', observed: 'unavailable', steps: [] }],
      artifacts: {
        'run-gone': {
          text: '# Retained report\n\nArtifact contents survive cleanup.',
          truncated: false,
          bytes: 50,
        },
      },
    };

    renderExpanded([launch], activity);

    fireEvent.click(screen.getByRole('button', { name: /^Show result from worker: unknown$/ }));
    expect(screen.getByText(/Artifact contents survive cleanup/)).toBeDefined();
  });

  it('merges keyless synthetic activity steps onto parallel rows without duplicating them', () => {
    const launch = asyncLaunch(
      {
        workflow: 'parallel',
        async: true,
        args: {
          tasks: [
            { agent: 'reviewer', label: 'Audit the server', task: 'Audit the server' },
            { agent: 'reviewer', label: 'Audit the client', task: 'Audit the client' },
          ],
        },
      },
      'workflow-1',
    );
    const activity: SubagentActivity = {
      runs: [
        {
          runId: 'workflow-1',
          state: 'running',
          observed: 'reported',
          startedAt: 100,
          currentStep: 1,
          steps: [
            {
              key: 'step:0',
              label: 'Audit the server',
              agent: 'reviewer',
              state: 'completed',
              durationMs: 400,
            },
            {
              key: 'step:1',
              label: 'Audit the client',
              agent: 'reviewer',
              state: 'running',
              startedAt: 110,
              currentTool: 'bash',
            },
          ],
        },
      ],
    };

    renderExpanded([launch], activity);

    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('1 running · 1 completed')).toBeDefined();
    const completedRow = screen
      .getByText('Audit the server', { selector: '.task-panel-subject' })
      .closest('li');
    expect(completedRow).toBeTruthy();
    expect(within(completedRow!).getByRole('img', { name: 'Completed' })).toBeTruthy();
    const runningRow = screen
      .getByText('Audit the client', { selector: '.task-panel-subject' })
      .closest('li');
    expect(runningRow).toBeTruthy();
    expect(within(runningRow!).getByRole('img', { name: 'Running' })).toBeTruthy();
    expect(within(runningRow!).getByText('bash')).toBeTruthy();
  });

  it('exposes distinct icon labels for queued, attention, partial, and unavailable states', () => {
    const { container } = render(
      <>
        <SubagentStatusIcon status="queued" />
        <SubagentStatusIcon status="attention" />
        <SubagentStatusIcon status="partial" />
        <SubagentStatusIcon status="unknown" />
      </>,
    );

    expect(screen.getByRole('img', { name: 'Queued' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Needs attention' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Partially complete' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'State unavailable' })).toBeTruthy();
    expect(container.querySelectorAll('.subagent-status-icon')).toHaveLength(4);
  });

  it('renders completed worker output artifact contents instead of artifact paths', () => {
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
      details: {
        runs: [
          {
            workflowRunId: 'workflow-1',
            agent: 'workflow',
            status: 'completed',
            childRuns: [
              { runId: 'child-1', workflowKey: 'task-1', agent: 'reviewer', status: 'completed' },
              { runId: 'child-2', workflowKey: 'task-2', agent: 'scout', status: 'failed' },
            ],
          },
        ],
      },
    };
    const activity: SubagentActivity = {
      runs: [],
      artifacts: {
        'child-1': {
          text: '## Reviewer report\n\nFound a crash in file-watcher.ts\n\nDetailed reproduction steps.',
          truncated: false,
          bytes: 89,
        },
      },
    };

    renderExpanded([launch, notice], activity);

    const toggles = screen.getAllByRole('button', { name: /Show result from/ });
    expect(toggles).toHaveLength(2);

    fireEvent.click(toggles[0]!);
    expect(screen.getByRole('heading', { name: 'Reviewer report' })).toBeDefined();
    expect(screen.getByText(/Detailed reproduction steps/)).toBeDefined();
    expect(screen.queryByText('/tmp/artifacts/child-1_reviewer_output.md')).toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: /Show result from/ })[0]!);
    expect(screen.getByText('tests failed')).toBeDefined();
  });

  it('shows completed single-worker output artifact contents in the expanded row', () => {
    const launch = asyncLaunch({ agent: 'worker', task: 'Implement the feature' }, 'run-single');
    const notice = completion('run-single', 'completed', { agent: 'worker' });
    const activity: SubagentActivity = {
      runs: [
        {
          runId: 'run-single',
          state: 'completed',
          observed: 'reported',
          steps: [],
        },
      ],
      artifacts: {
        'run-single': {
          text: '# Worker report\n\nAll tests passed.',
          truncated: true,
          bytes: 100_000,
        },
      },
    };

    renderExpanded([launch, notice], activity);

    fireEvent.click(screen.getByRole('button', { name: /Show result from/ }));
    expect(screen.getByRole('heading', { name: 'Worker report' })).toBeDefined();
    expect(screen.getByText(/All tests passed/)).toBeDefined();
    expect(screen.getByText(/Final result truncated/)).toBeDefined();
  });

  it('prefers structured output over an intermediate text artifact for completed workers', () => {
    const launch = asyncLaunch({ agent: 'reviewer', task: 'Review work item' }, 'workflow-1');
    const notice = completion('workflow-1', 'completed', {
      childRuns: [
        {
          runId: 'child-review',
          workflowKey: 'review-1',
          agent: 'reviewer',
          status: 'completed',
        },
      ],
    });
    const activity: SubagentActivity = {
      runs: [
        {
          runId: 'workflow-1',
          state: 'completed',
          observed: 'reported',
          steps: [
            {
              key: 'review-1',
              runId: 'child-review',
              label: 'Review work item',
              agent: 'reviewer',
              state: 'completed',
            },
          ],
        },
      ],
      artifacts: {
        'child-review': {
          text: 'Checking exact line numbers for a downstream note.',
          truncated: false,
          bytes: 54,
        },
      },
      structuredOutputs: {
        'child-review': JSON.stringify({
          verdict: 'ok',
          summary: 'All acceptance criteria are satisfied.',
          findings: [
            {
              severity: 'P2',
              title: 'Minor note',
              location: 'src/example.ts:10',
              evidence: 'Observed detail.',
              requiredFix: 'Optional cleanup.',
            },
          ],
        }),
      },
    };

    renderExpanded([launch, notice], activity);

    fireEvent.click(screen.getAllByRole('button', { name: /Show result from/ })[0]!);
    expect(screen.getByText('Verdict:')).toBeDefined();
    expect(screen.getByText('ok')).toBeDefined();
    expect(screen.getByText(/All acceptance criteria are satisfied/)).toBeDefined();
    expect(screen.getByText(/Minor note/)).toBeDefined();
    expect(screen.queryByText(/Checking exact line numbers/)).toBeNull();
  });

  it('shows a synchronous completed subagent final result when expanded', () => {
    renderExpanded([
      makeTool(
        { agent: 'planner', task: 'Plan the change' },
        {
          status: 'completed',
          result: [{ type: 'text', text: 'Run fan-out: 1/64 used, 63 remaining\nProgress note' }],
          details: {
            results: [
              {
                finalOutput: 'Progress note',
                structuredOutput: { summary: 'Plan result summary', workItems: [] },
              },
            ],
          },
        },
      ),
    ]);

    fireEvent.click(screen.getByRole('button', { name: /Show result from/ }));
    expect(screen.getByText(/Plan result summary/)).toBeDefined();
    expect(screen.queryByText(/Progress note/)).toBeNull();
  });
});
