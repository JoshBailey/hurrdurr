// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { BashItem, ToolItem } from '../shared/types';
import { Transcript } from './Transcript';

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

afterEach(() => cleanup());

describe('Transcript tools', () => {
  it('limits long results to ten lines until manually expanded', () => {
    const output = Array.from({ length: 80 }, (_, index) => `line ${index + 1}`).join('\n');
    render(
      <Transcript
        items={[
          makeTool('read', { path: 'src/App.tsx', offset: 10, limit: 3 }, textResult(output)),
        ]}
      />,
    );

    expect(screen.getByRole('article', { name: 'Read src/App.tsx:10–12' })).toBeDefined();
    expect(screen.queryByLabelText('Content')).toBeNull();
    const cardToggle = screen.getByRole('button', {
      name: 'Read src/App.tsx:10–12: Show details',
    });
    expect(cardToggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(cardToggle);
    const content = screen.getByLabelText('Content');
    expect(content.textContent).toBe(output);
    expect(content.textContent).toContain('line 80');
    expect(content.classList.contains('tool-scroll')).toBe(true);
    expect(content.parentElement?.classList.contains('is-collapsed')).toBe(true);
    const expand = screen.getByRole('button', { name: 'Show all 80 lines: Content' });
    expect(expand.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(expand);
    expect(content.parentElement?.classList.contains('is-collapsed')).toBe(false);
    expect(expand.getAttribute('aria-expanded')).toBe('true');
    expect(expand.textContent).toBe('Show first 10 lines');
    expect(content.textContent).toBe(output);
    expect(screen.queryByText('Arguments')).toBeNull();
    expect(screen.queryByText('completed')).toBeNull();
  });

  it('renders legacy edit arguments as an immediate diff', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'edit',
            { path: 'a.ts', oldText: 'const value = 1;\n', newText: 'const value = 2;\n' },
            textResult('Applied'),
          ),
        ]}
      />,
    );

    expect(screen.getByRole('article', { name: 'Edit a.ts' })).toBeDefined();
    expect(screen.getByText('- const value = 1;')).toBeDefined();
    expect(screen.getByText('+ const value = 2;')).toBeDefined();
    expect(screen.getByLabelText('Result').textContent).toBe('Applied');
    expect(screen.queryByText('Arguments')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it("renders Pi's multi-edit argument shape and prefers its provided diff", () => {
    render(
      <Transcript
        items={[
          makeTool('edit', {
            path: 'a.ts',
            edits: [
              { oldText: 'const a = 1;', newText: 'const a = 2;' },
              { oldText: 'const b = 1;', newText: 'const b = 2;' },
            ],
          }),
        ]}
      />,
    );
    expect(screen.getByLabelText('Change 1').textContent).toContain('- const a = 1;');
    expect(screen.getByLabelText('Change 2').textContent).toContain('+ const b = 2;');

    render(
      <Transcript
        items={[
          makeTool(
            'edit',
            {
              path: 'b.ts',
              edits: [{ oldText: 'before', newText: 'after' }],
            },
            { details: { diff: '@@ -1 +1 @@\n-before\n+after' } },
          ),
        ]}
      />,
    );
    expect(screen.getByLabelText('Changes').textContent).toContain('@@ -1 +1 @@');
    expect(screen.getByLabelText('Changes').textContent).toContain('+after');
  });

  it('applies the same manual expansion to long diffs', () => {
    const diff = Array.from({ length: 12 }, (_, index) => `+line ${index + 1}`).join('\n');
    render(
      <Transcript
        items={[
          makeTool(
            'edit',
            { path: 'a.ts', edits: [{ oldText: '', newText: 'new' }] },
            { details: { diff } },
          ),
        ]}
      />,
    );

    const changes = screen.getByLabelText('Changes');
    expect(changes.textContent).toBe(diff.replaceAll('\n', ''));
    expect(changes.parentElement?.classList.contains('is-collapsed')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 12 lines: Changes' }));
    expect(changes.parentElement?.classList.contains('is-collapsed')).toBe(false);
  });

  it('shows complete written content instead of raw JSON escaping', () => {
    const content = 'first line\nsecond line\nfinal line';
    render(
      <Transcript
        items={[makeTool('write', { path: 'notes.txt', content }, textResult('Written'))]}
      />,
    );

    expect(screen.getByRole('article', { name: 'Write notes.txt' })).toBeDefined();
    expect(screen.getByLabelText('Written content').textContent).toBe(content);
  });

  it('shows only the first command line until a bash card is expanded', () => {
    const command = 'printf first\nprintf second';
    const output = 'first output line\nfinal output line';
    render(
      <Transcript items={[makeTool('bash', { command, timeout: 120 }, textResult(output))]} />,
    );

    expect(screen.getByRole('article', { name: `Run ${command}` })).toBeDefined();
    expect(screen.getByText('printf first')).toBeDefined();
    expect(screen.queryByText('printf second')).toBeNull();
    expect(screen.queryByLabelText('Output')).toBeNull();
    expect(screen.queryByLabelText('Options')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Run printf first: Show details' }));
    expect(
      screen.getByRole('button', { name: 'Run printf first: Hide details' }).querySelector('code')
        ?.textContent,
    ).toBe(command);
    expect(screen.getByLabelText('Output').textContent).toBe(output);
    expect(screen.getByLabelText('Options').textContent).toContain('"timeout": 120');
    expect(
      screen
        .getByRole('button', { name: 'Run printf first: Hide details' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('presents search and fetch targets while preserving their other options', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'web_search',
            { queries: ['Pi transcripts', 'React tool rendering'], numResults: 2 },
            textResult('first search result\nlast search result'),
          ),
          makeTool(
            'fetch_content',
            { url: 'https://example.com/docs', mode: 'raw' },
            textResult('complete fetched body'),
          ),
        ]}
      />,
    );

    const search = screen.getByRole('article', {
      name: 'Search Pi transcripts | React tool rendering',
    });
    expect(within(search).getByLabelText('Options').textContent).toContain('"numResults": 2');
    expect(screen.getByRole('article', { name: 'Fetch https://example.com/docs' })).toBeDefined();
    expect(screen.getByText('complete fetched body')).toBeDefined();
  });

  it('shows a subagent task and result without recursively nesting transcript items', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'subagent',
            { agent: 'Explore', task: 'Inspect the transcript renderer', worktree: false },
            textResult('Renderer findings'),
          ),
        ]}
      />,
    );

    expect(screen.getByRole('article', { name: 'Delegate Explore' })).toBeDefined();
    expect(screen.getByLabelText('Delegated task').textContent).toBe(
      'Inspect the transcript renderer',
    );
    expect(screen.getByLabelText('Result').textContent).toBe('Renderer findings');
    expect(screen.getByLabelText('Options').textContent).toContain('"worktree": false');
  });

  it('presents task creation with a title, ID, status, and description', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'TaskCreate',
            {
              subject: 'Improve task activity',
              description: 'Show workflow progress without diagnostic noise.',
              activeForm: 'Improving task activity',
            },
            textResult('Task #42 created successfully.'),
          ),
        ]}
      />,
    );

    const article = screen.getByRole('article', { name: 'Task created Improve task activity' });
    expect(article.classList.contains('task-call')).toBe(true);
    expect(article.classList.contains('task-pending')).toBe(true);
    expect(within(article).getByText('#42')).toBeDefined();
    expect(within(article).getByText('Pending')).toBeDefined();
    expect(
      within(article).getByText('Show workflow progress without diagnostic noise.'),
    ).toBeDefined();
    expect(within(article).queryByText('Task #42 created successfully.')).toBeNull();
    expect(within(article).queryByLabelText('Arguments')).toBeNull();
  });

  it('distinguishes an in-progress task update', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'TaskUpdate',
            {
              taskId: '42',
              status: 'in_progress',
              subject: 'Improve task activity',
            },
            textResult('Updated task #42 status'),
          ),
        ]}
      />,
    );

    const article = screen.getByRole('article', { name: 'Task updated Improve task activity' });
    expect(article.classList.contains('task-in_progress')).toBe(true);
    expect(within(article).getByText('#42')).toBeDefined();
    expect(within(article).getByText('In progress')).toBeDefined();
    expect(within(article).queryByText('Updated task #42 status')).toBeNull();
  });

  it('gives task completion a distinct success treatment', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'TaskUpdate',
            { taskId: '42', status: 'completed' },
            textResult('Updated task #42 status'),
          ),
        ]}
      />,
    );

    const article = screen.getByRole('article', { name: 'Task completed #42' });
    expect(article.classList.contains('task-completed')).toBe(true);
    expect(within(article).getByText('Completed')).toBeDefined();
    expect(within(article).queryByLabelText('Result')).toBeNull();
    expect(within(article).queryByLabelText('Options')).toBeNull();
  });

  it('does not present a failed completion update as completed', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'TaskUpdate',
            { taskId: '42', status: 'completed' },
            { status: 'error', ...textResult('Task update was rejected') },
          ),
        ]}
      />,
    );

    const article = screen.getByRole('article', { name: 'Task update failed #42' });
    expect(article.classList.contains('task-error')).toBe(true);
    expect(article.classList.contains('task-completed')).toBe(false);
    expect(within(article).queryByText('Completed')).toBeNull();
    expect(within(article).getByRole('alert').textContent).toBe('Task update was rejected');
  });

  it('presents TaskList as readable tasks with status badges', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'TaskList',
            {},
            textResult('#41 [pending] Design task list\n#42 [completed] Improve task activity'),
          ),
        ]}
      />,
    );

    const article = screen.getByRole('article', { name: 'Task list 2 tasks' });
    expect(within(article).getByText('#41')).toBeDefined();
    expect(within(article).getByText('Design task list')).toBeDefined();
    expect(within(article).getByText('Pending')).toBeDefined();
    expect(within(article).getByText('#42')).toBeDefined();
    expect(within(article).getByText('Improve task activity')).toBeDefined();
    expect(within(article).getByText('Completed')).toBeDefined();
    expect(within(article).queryByLabelText('Result')).toBeNull();
    expect(article.textContent).not.toContain('[completed]');
  });

  it('gives TaskList a human-friendly empty state', () => {
    render(<Transcript items={[makeTool('TaskList', {}, textResult('No tasks found.'))]} />);

    const article = screen.getByRole('article', { name: 'Task list 0 tasks' });
    expect(within(article).getByText('No tasks yet.')).toBeDefined();
    expect(within(article).queryByText('No tasks found.')).toBeNull();
  });

  it('presents TaskGet as task details including multiline descriptions', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'TaskGet',
            { taskId: '42' },
            textResult(
              'Task #42: Improve task activity\nStatus: in_progress\nDescription: First line\nSecond line',
            ),
          ),
        ]}
      />,
    );

    const article = screen.getByRole('article', { name: 'Task details Improve task activity' });
    expect(article.classList.contains('task-in_progress')).toBe(true);
    expect(within(article).getByText('#42')).toBeDefined();
    expect(within(article).getByText('In progress')).toBeDefined();
    expect(article.querySelector('.task-description')?.textContent).toBe('First line\nSecond line');
    expect(within(article).queryByLabelText('Result')).toBeNull();
    expect(article.textContent).not.toContain('Status: in_progress');
  });

  it('retains the raw fallback for unrecognized task output', () => {
    render(
      <Transcript items={[makeTool('TaskList', {}, textResult('Unexpected task payload'))]} />,
    );

    const article = screen.getByRole('article', { name: 'TaskList' });
    expect(article.classList.contains('task-call')).toBe(false);
    expect(within(article).getByLabelText('Result').textContent).toBe('Unexpected task payload');
  });

  it('uses complete raw arguments and results for unknown tools', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'mystery_tool',
            { path: 'a.ts', nested: { enabled: true } },
            { status: 'error', ...textResult('raw failure details') },
          ),
        ]}
      />,
    );

    expect(screen.getByLabelText('Arguments').textContent).toContain('"enabled": true');
    expect(screen.getByLabelText('Result').textContent).toBe('raw failure details');
    expect(screen.getByText('Failed')).toBeDefined();
  });

  it('labels output already truncated by Pi and preserves a full-output path', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'bash',
            { command: 'long-command' },
            {
              details: {
                truncation: { truncated: true },
                fullOutputPath: '/tmp/pi-full-output.log',
              },
              ...textResult('available output'),
            },
          ),
        ]}
      />,
    );

    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Run long-command: Show details' }));
    expect(screen.getByRole('note').textContent).toContain('Pi truncated this output');
    expect(screen.getByRole('note').textContent).toContain('/tmp/pi-full-output.log');
    expect(screen.getByLabelText('Output').textContent).toBe('available output');
  });

  it('uses the same card disclosure for direct bash entries', () => {
    const item: BashItem = {
      id: 'bash-1',
      type: 'bash',
      command: 'false',
      output: 'complete failure output',
      exitCode: 1,
      cancelled: false,
      truncated: true,
      timestamp: 1,
    };
    const { container } = render(<Transcript items={[item]} />);

    expect(screen.getByRole('article', { name: 'Run false' })).toBeDefined();
    expect(screen.queryByLabelText('Command output')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Run false: Show details' }));
    expect(screen.getByLabelText('Command output').textContent).toBe('complete failure output');
    expect(screen.getByText('Exit 1')).toBeDefined();
    expect(screen.getByRole('note').textContent).toContain('Pi truncated this output');
    expect(container.querySelector('details')).toBeNull();
  });
});
