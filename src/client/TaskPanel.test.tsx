// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { ToolItem } from '../shared/types';
import { TaskPanel } from './TaskPanel';

function makeTool(
  name: string,
  args: Record<string, unknown>,
  overrides: Partial<ToolItem> = {},
): ToolItem {
  return {
    id: `tool-${name}`,
    type: 'tool',
    callId: `call-${name}`,
    name,
    arguments: args,
    timestamp: 1,
    status: 'completed',
    ...overrides,
  };
}

function textResult(text: string): Pick<ToolItem, 'result'> {
  return { result: [{ type: 'text', text }] };
}

function createdTask(subject = 'Improve task activity'): ToolItem {
  return makeTool(
    'TaskCreate',
    { subject, description: 'Show workflow progress without diagnostic noise.' },
    textResult('Task #42 created successfully.'),
  );
}

afterEach(() => cleanup());

describe('TaskPanel', () => {
  it('shows only the task title and a status icon', () => {
    render(<TaskPanel items={[createdTask()]} />);

    const panel = screen.getByRole('region', { name: 'Session tasks' });
    expect(within(panel).getByText('Tasks')).toBeDefined();
    expect(panel.firstElementChild?.className).toBe('task-panel-heading');
    expect(within(panel).getByText('Improve task activity')).toBeDefined();
    expect(within(panel).getByRole('img', { name: 'Pending' })).toBeDefined();
    expect(within(panel).queryByText('#42')).toBeNull();
    expect(
      within(panel).queryByText('Show workflow progress without diagnostic noise.'),
    ).toBeNull();
    expect(within(panel).queryByRole('heading')).toBeNull();
    expect(within(panel).queryByText('1 task')).toBeNull();
  });

  it('collapses and expands the task list from its header', () => {
    render(<TaskPanel items={[createdTask()]} />);

    const toggle = screen.getByRole('button', { name: 'Tasks' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('list', { name: 'Task list' })).toBeDefined();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('list', { name: 'Task list' })).toBeNull();
    expect(screen.queryByRole('img', { name: 'Pending' })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('list', { name: 'Task list' })).toBeDefined();
    expect(screen.getByRole('img', { name: 'Pending' })).toBeDefined();
  });

  it('shows task creation progress and reconciles the returned task ID', () => {
    const creating = makeTool(
      'TaskCreate',
      { subject: 'Improve task activity' },
      {
        status: 'running',
      },
    );
    const { rerender } = render(<TaskPanel items={[creating]} />);

    expect(screen.getByRole('img', { name: 'Creating' })).toBeDefined();
    expect(screen.queryByText('#42')).toBeNull();

    rerender(<TaskPanel items={[createdTask()]} />);
    expect(screen.queryByRole('img', { name: 'Creating' })).toBeNull();
    expect(screen.queryByText('#42')).toBeNull();
    expect(screen.getByRole('img', { name: 'Pending' })).toBeDefined();
  });

  it('updates one existing task as its status changes', () => {
    const items = [
      createdTask(),
      makeTool(
        'TaskUpdate',
        { taskId: '42', status: 'in_progress' },
        { ...textResult('Updated task #42 status'), status: 'running' },
      ),
    ];
    const { rerender } = render(<TaskPanel items={items} />);

    expect(screen.getByRole('img', { name: 'Pending' })).toBeDefined();
    expect(screen.queryByRole('img', { name: 'In progress' })).toBeNull();

    items[1] = { ...items[1], status: 'completed' } as ToolItem;
    rerender(<TaskPanel items={[...items]} />);
    const panel = screen.getByRole('region', { name: 'Session tasks' });
    const inProgressIcon = within(panel).getByRole('img', { name: 'In progress' });
    expect(inProgressIcon.querySelector('.status-dot')).not.toBeNull();
    expect(inProgressIcon.textContent).toBe('');
    expect(within(panel).getAllByText('Improve task activity')).toHaveLength(1);
    expect(
      within(panel).queryByText('Show workflow progress without diagnostic noise.'),
    ).toBeNull();

    items[1] = {
      ...items[1],
      arguments: { taskId: '42', status: 'completed' },
    } as ToolItem;
    rerender(<TaskPanel items={[...items]} />);
    expect(screen.getByRole('img', { name: 'Completed' })).toBeDefined();
    expect(screen.queryByRole('img', { name: 'In progress' })).toBeNull();
  });

  it('supports update-only history and ignores failed mutations', () => {
    const { rerender } = render(
      <TaskPanel
        items={[
          makeTool(
            'TaskUpdate',
            { taskId: 7, subject: 'Recovered task', status: 'in_progress' },
            textResult('Updated task #7 status'),
          ),
        ]}
      />,
    );
    expect(screen.getByText('Recovered task')).toBeDefined();
    expect(screen.queryByText('#7')).toBeNull();
    expect(screen.getByRole('img', { name: 'In progress' })).toBeDefined();

    rerender(
      <TaskPanel
        items={[
          createdTask(),
          makeTool(
            'TaskUpdate',
            { taskId: '42', status: 'completed' },
            { status: 'error', ...textResult('Task update was rejected') },
          ),
        ]}
      />,
    );
    expect(screen.getByRole('img', { name: 'Pending' })).toBeDefined();
    expect(screen.queryByRole('img', { name: 'Completed' })).toBeNull();
  });

  it('reconciles the whole panel from TaskList before applying later updates', () => {
    render(
      <TaskPanel
        items={[
          createdTask(),
          makeTool(
            'TaskCreate',
            { subject: 'Obsolete task' },
            textResult('Task #43 created successfully.'),
          ),
          makeTool(
            'TaskList',
            {},
            textResult('#42 [completed] Improve task activity\n#7 [pending] Recovered task'),
          ),
          makeTool(
            'TaskUpdate',
            { taskId: '7', status: 'in_progress' },
            textResult('Updated task #7 status'),
          ),
        ]}
      />,
    );

    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('Improve task activity')).toBeDefined();
    expect(screen.getByRole('img', { name: 'Completed' })).toBeDefined();
    expect(screen.getByText('Recovered task')).toBeDefined();
    expect(screen.getByRole('img', { name: 'In progress' })).toBeDefined();
    expect(screen.queryByText('Obsolete task')).toBeNull();
  });

  it('clears the panel for an empty TaskList snapshot', () => {
    const { container } = render(
      <TaskPanel
        items={[createdTask(), makeTool('TaskList', {}, textResult('No tasks found.'))]}
      />,
    );

    expect(screen.queryByText('Improve task activity')).toBeNull();
    expect(container.firstChild).toBeNull();
  });

  it('merges TaskGet results individually and removes deleted tasks', () => {
    const { rerender } = render(
      <TaskPanel
        items={[
          createdTask(),
          makeTool(
            'TaskGet',
            { taskId: '42' },
            textResult('Task #42: Updated from lookup\nStatus: in_progress'),
          ),
          makeTool(
            'TaskGet',
            { taskId: '7' },
            textResult('Task #7: Recovered task\nStatus: pending'),
          ),
        ]}
      />,
    );

    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('Updated from lookup')).toBeDefined();
    expect(screen.getByRole('img', { name: 'In progress' })).toBeDefined();
    expect(screen.getByText('Recovered task')).toBeDefined();
    expect(screen.getByRole('img', { name: 'Pending' })).toBeDefined();

    rerender(
      <TaskPanel
        items={[
          createdTask(),
          makeTool(
            'TaskGet',
            { taskId: '42' },
            textResult('Task #42: Improve task activity\nStatus: deleted'),
          ),
          makeTool(
            'TaskGet',
            { taskId: '7' },
            textResult('Task #7: Recovered task\nStatus: pending'),
          ),
        ]}
      />,
    );
    expect(screen.queryByText('Improve task activity')).toBeNull();
    expect(screen.getByText('Recovered task')).toBeDefined();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('ignores failed list and lookup calls', () => {
    render(
      <TaskPanel
        items={[
          createdTask(),
          makeTool('TaskList', {}, { status: 'error', ...textResult('Task list failed') }),
          makeTool(
            'TaskGet',
            { taskId: '42' },
            { status: 'error', ...textResult('Task lookup failed') },
          ),
        ]}
      />,
    );

    expect(screen.getByText('Improve task activity')).toBeDefined();
    expect(screen.getByRole('img', { name: 'Pending' })).toBeDefined();
  });

  it('scrolls to the bottom only when projected task states change', () => {
    const created = createdTask();
    const inProgress = makeTool(
      'TaskUpdate',
      { taskId: '42', status: 'in_progress' },
      textResult('Updated task #42 status'),
    );
    const { rerender } = render(<TaskPanel items={[created, inProgress]} />);
    const panel = screen.getByRole('region', { name: 'Session tasks' });
    Object.defineProperty(panel, 'scrollHeight', { configurable: true, value: 480 });

    panel.scrollTop = 12;
    rerender(<TaskPanel items={[created, inProgress]} />);
    expect(panel.scrollTop).toBe(12);

    const completed = makeTool(
      'TaskUpdate',
      { taskId: '42', status: 'completed' },
      textResult('Updated task #42 status'),
    );
    rerender(<TaskPanel items={[created, completed]} />);
    expect(panel.scrollTop).toBe(480);
  });

  it('removes a task when its status changes to deleted', () => {
    const { container } = render(
      <TaskPanel
        items={[
          createdTask(),
          makeTool(
            'TaskUpdate',
            { taskId: '42', status: 'deleted' },
            textResult('Deleted task #42'),
          ),
        ]}
      />,
    );

    expect(screen.queryByText('Improve task activity')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Session tasks' })).toBeNull();
    expect(container.firstChild).toBeNull();
  });

  it('renders nothing when the transcript has no task mutations', () => {
    const { container } = render(<TaskPanel items={[]} />);
    expect(container.firstChild).toBeNull();
  });
});
