// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { ToolItem } from '../shared/types';
import { SubagentActionCard } from './SubagentActionCard';
import { ToolCard } from './ToolCall';

const RUN_ID = '03936245-7fea-4ab0-945c-9533dc947c6a';

function makeTool(action: string, result: string, overrides: Partial<ToolItem> = {}): ToolItem {
  return {
    id: `tool-${action}`,
    type: 'tool',
    callId: `call-${action}`,
    name: 'subagent',
    arguments: { action },
    timestamp: 1,
    status: 'completed',
    result: result ? [{ type: 'text', text: result }] : [],
    ...overrides,
  };
}

afterEach(() => cleanup());

describe('SubagentActionCard', () => {
  it('keeps generic output and arguments behind progressive disclosure', () => {
    render(
      <SubagentActionCard tool={makeTool('list', 'Executable agents:\n- scout: Reads code')} />,
    );

    const toggle = screen.getByRole('button', { name: 'List agents: Show details' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/Executable agents/)).toBeNull();
    expect(screen.queryByLabelText('Arguments')).toBeNull();

    fireEvent.click(toggle);
    expect(screen.getByLabelText('Result').textContent).toContain('Executable agents');
    const technical = screen.getByText('Technical details').parentElement as HTMLDetailsElement;
    expect(technical.open).toBe(false);

    fireEvent.click(screen.getByText('Technical details'));
    expect(technical.open).toBe(true);
    expect(screen.getByLabelText('Arguments').textContent).toContain('"action": "list"');
  });

  it('summarizes targeted status without exposing the report by default', () => {
    render(
      <SubagentActionCard
        tool={makeTool('status', `Run: ${RUN_ID}\nState: running\nMode: single`, {
          arguments: { action: 'status', id: RUN_ID },
        })}
      />,
    );

    expect(screen.getByRole('button', { name: 'Run status 03936245: Show details' })).toBeDefined();
    expect(screen.getByRole('img', { name: 'Running' })).toBeDefined();
    expect(screen.queryByText('running')).toBeNull();
    expect(screen.queryByText(/Mode: single/)).toBeNull();
  });

  it('uses the shared completed icon for a terminal run status', () => {
    render(<SubagentActionCard tool={makeTool('status', 'Run: run-1\nState: completed')} />);

    expect(screen.getByRole('img', { name: 'Completed' })).toBeDefined();
    expect(screen.queryByText('completed')).toBeNull();
  });

  it('uses structured steering delivery state and hides the message preview', () => {
    render(
      <SubagentActionCard
        tool={makeTool(
          'steer',
          'Steering queued.\n\nMessage sent:\n```text\nCheck the tests\n```',
          {
            arguments: { action: 'steer', id: RUN_ID, message: 'Check the tests' },
            details: {
              steering: { state: 'pending', deliveryStatus: 'queued', sourceRunId: RUN_ID },
            },
          },
        )}
      />,
    );

    expect(screen.getByText('Queued')).toBeDefined();
    expect(screen.queryByText(/Check the tests/)).toBeNull();
  });

  it('surfaces the new run id from a resume receipt', () => {
    render(
      <SubagentActionCard
        tool={makeTool(
          'resume',
          `Revived async subagent from old-run.\nRevived run: ${RUN_ID}\nAgent: scout`,
          {
            arguments: { action: 'resume', id: 'old-run', message: 'Continue' },
          },
        )}
      />,
    );

    expect(screen.getByText('New run 03936245')).toBeDefined();
    expect(screen.queryByText(/Agent: scout/)).toBeNull();
  });

  it('auto-expands validation errors as readable issues instead of JSON', () => {
    render(
      <SubagentActionCard
        tool={makeTool(
          'validate',
          JSON.stringify({
            ok: false,
            errors: [{ message: 'Unknown agent', line: 4, column: 2 }, 'Invalid syntax'],
          }),
          { status: 'error' },
        )}
      />,
    );

    expect(
      screen
        .getByRole('button', { name: 'Validate workflow: Hide details' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    expect(screen.getByText('4:2: Unknown agent')).toBeDefined();
    expect(screen.getByText('Invalid syntax')).toBeDefined();
    expect(screen.getByRole('img', { name: 'Failed' })).toBeDefined();
    expect(screen.getByText('2 errors')).toBeDefined();
    const technical = screen.getByText('Technical details').parentElement as HTMLDetailsElement;
    expect(technical.open).toBe(false);
  });

  it('summarizes command snapshots and reveals their output only on demand', () => {
    render(
      <SubagentActionCard
        tool={makeTool(
          'command.status',
          JSON.stringify({
            runId: RUN_ID,
            index: 0,
            commands: [{ toolCallId: 'call-7', state: 'yielded', output: 'Server ready' }],
          }),
          { arguments: { action: 'command.status', id: RUN_ID, options: { index: 0 } } },
        )}
      />,
    );

    expect(screen.getByText('Yielded')).toBeDefined();
    expect(screen.queryByText('Server ready')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check command 03936245: Show details' }));
    expect(screen.getByText('Server ready')).toBeDefined();
  });

  it('expands an action that transitions to an error state', () => {
    const running = makeTool('stop', '', {
      status: 'running',
      arguments: { action: 'stop', id: RUN_ID },
    });
    const { rerender } = render(<SubagentActionCard tool={running} />);
    expect(screen.getByRole('img', { name: 'Running' })).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();

    rerender(
      <SubagentActionCard
        tool={{
          ...running,
          status: 'error',
          result: [{ type: 'text', text: 'Run already stopped' }],
        }}
      />,
    );
    expect(screen.getByRole('alert').textContent).toBe('Run already stopped');
    expect(screen.getByRole('img', { name: 'Failed' })).toBeDefined();
  });

  it('uses management presentation before the legacy task-based delegate card', () => {
    render(
      <ToolCard
        tool={makeTool('resume', 'Revived run: new-run', {
          arguments: { action: 'resume', id: 'old-run', task: 'Continue the retained child' },
        })}
      />,
    );

    expect(screen.getByRole('button', { name: 'Resume run old-run: Show details' })).toBeDefined();
    expect(screen.queryByText('Delegate')).toBeNull();
    expect(screen.queryByText('Continue the retained child')).toBeNull();
  });
});
