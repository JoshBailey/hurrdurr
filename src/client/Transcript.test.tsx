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
    const written = screen.getByLabelText('Written content');
    expect(written.classList.contains('diff-view')).toBe(true);
    expect(written.textContent).toBe('+ first line+ second line+ final line');
    const lines = Array.from(written.querySelectorAll('.diff-line'));
    expect(lines.map((line) => line.textContent)).toEqual([
      '+ first line',
      '+ second line',
      '+ final line',
    ]);
    expect(lines.every((line) => line.classList.contains('added'))).toBe(true);
  });

  it('does not render a blank added line for trailing newlines in written content', () => {
    render(
      <Transcript
        items={[
          makeTool('write', { path: 'notes.txt', content: 'alpha\nbeta\n' }, textResult('Written')),
        ]}
      />,
    );

    const lines = Array.from(
      screen.getByLabelText('Written content').querySelectorAll('.diff-line'),
    );
    expect(lines.map((line) => line.textContent)).toEqual(['+ alpha', '+ beta']);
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

  it('expands image reads by default and supports full-screen zoom and pan', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'read',
            { path: 'diagram.png' },
            { result: [{ type: 'image', mimeType: 'image/png', imageId: 'image-data' }] },
          ),
        ]}
      />,
    );

    const toggle = screen.getByRole('button', { name: 'Read diagram.png: Hide details' });
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    // Image bytes are fetched from their own cacheable URL and decoded lazily, so a long
    // transcript neither ships nor decodes megabytes of base64 up front.
    const thumbnail = screen.getByRole('img', { name: 'Tool result attachment' });
    expect(thumbnail.getAttribute('src')).toBe('/api/images/image-data');
    expect(thumbnail.getAttribute('loading')).toBe('lazy');
    expect(thumbnail.getAttribute('decoding')).toBe('async');
    fireEvent.click(screen.getByRole('button', { name: 'Open image full screen' }));

    const viewer = screen.getByRole('dialog', { name: 'Tool result attachment' });
    fireEvent.click(within(viewer).getByRole('button', { name: 'Zoom in' }));
    expect(within(viewer).getByLabelText('Zoom level').textContent).toBe('125%');

    const stage = within(viewer).getByLabelText('Image pan and zoom area');
    fireEvent.pointerDown(stage, { pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(stage, { pointerId: 1, clientX: 140, clientY: 120 });
    expect(within(viewer).getByRole('img').style.transform).toBe(
      'translate(40px, 20px) scale(1.25)',
    );

    fireEvent.click(within(viewer).getByRole('button', { name: 'Reset' }));
    fireEvent.pointerDown(stage, { pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerDown(stage, { pointerId: 2, clientX: 200, clientY: 200 });
    fireEvent.pointerMove(stage, { pointerId: 2, clientX: 300, clientY: 300 });
    expect(within(viewer).getByLabelText('Zoom level').textContent).toBe('200%');
    fireEvent.pointerUp(stage, { pointerId: 2, clientX: 300, clientY: 300 });
    fireEvent.pointerUp(stage, { pointerId: 1, clientX: 100, clientY: 100 });

    fireEvent.keyDown(viewer, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('expands tool cards that return image blocks from tools other than read', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'codemode',
            { script: 'await image(await generate())' },
            {
              result: [
                {
                  type: 'text',
                  text: '[Image saved to /tmp/pi-codemode/one.png (image/png, 12 KB)]',
                },
                { type: 'image', mimeType: 'image/png', imageId: 'generated-image' },
              ],
            },
          ),
          makeTool(
            'fetch_content',
            { url: 'https://example.com/chart.png' },
            { result: [{ type: 'image', mimeType: 'image/png', imageId: 'fetched-image' }] },
          ),
        ]}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'codemode: Hide details' }).getAttribute('aria-expanded'),
    ).toBe('true');
    expect(screen.getByText(/Image saved to \/tmp\/pi-codemode\/one.png/)).toBeDefined();
    expect(
      screen
        .getByRole('button', { name: 'Fetch https://example.com/chart.png: Hide details' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    expect(screen.getAllByRole('button', { name: 'Open image full screen' })).toHaveLength(2);
  });

  it('expands a read card when its image result arrives', async () => {
    const runningRead = makeTool('read', { path: 'diagram.png' }, { status: 'running' });
    const { rerender } = render(<Transcript items={[runningRead]} />);
    const runningIcon = screen.getByRole('img', { name: 'Running' });
    expect(runningIcon.querySelector('.status-dot')).not.toBeNull();
    expect(runningIcon.textContent).toBe('');
    expect(
      screen
        .getByRole('button', { name: 'Read diagram.png: Show details' })
        .getAttribute('aria-expanded'),
    ).toBe('false');

    rerender(
      <Transcript
        items={[
          {
            ...runningRead,
            status: 'completed',
            result: [{ type: 'image', mimeType: 'image/png', imageId: 'image-data' }],
          },
        ]}
      />,
    );

    expect(
      (await screen.findByRole('button', { name: 'Read diagram.png: Hide details' })).getAttribute(
        'aria-expanded',
      ),
    ).toBe('true');
    expect(screen.getByRole('button', { name: 'Open image full screen' })).toBeDefined();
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
    expect(within(search).queryByLabelText('Results')).toBeNull();
    expect(within(search).queryByLabelText('Options')).toBeNull();
    const searchToggle = within(search).getByRole('button', {
      name: 'Search Pi transcripts | React tool rendering: Show details',
    });
    expect(searchToggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(searchToggle);
    expect(searchToggle.getAttribute('aria-expanded')).toBe('true');
    expect(within(search).getByLabelText('Results').textContent).toBe(
      'first search result\nlast search result',
    );
    expect(within(search).getByLabelText('Options').textContent).toContain('"numResults": 2');
    const fetch = screen.getByRole('article', { name: 'Fetch https://example.com/docs' });
    expect(within(fetch).queryByText('complete fetched body')).toBeNull();
    const fetchToggle = within(fetch).getByRole('button', {
      name: 'Fetch https://example.com/docs: Show details',
    });
    expect(fetchToggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(fetchToggle);
    expect(fetchToggle.getAttribute('aria-expanded')).toBe('true');
    expect(within(fetch).getByLabelText('Content').textContent).toBe('complete fetched body');
    expect(within(fetch).getByLabelText('Options').textContent).toContain('"mode": "raw"');
  });

  it('projects subagent launches and lifecycle notices out of the chronological stream', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'subagent',
            { agent: 'Explore', task: 'Inspect the transcript renderer', worktree: false },
            textResult('Renderer findings'),
          ),
          {
            id: 'completion',
            type: 'message',
            role: 'custom',
            customType: 'subagent-notify',
            content: [{ type: 'text', text: 'Background task completed: **Explore**' }],
            timestamp: 2,
          },
        ]}
      />,
    );

    expect(screen.queryByRole('article', { name: 'Delegate Explore' })).toBeNull();
    expect(screen.queryByText('Background task completed: **Explore**')).toBeNull();
    expect(screen.queryByText('No persisted messages yet. Send a prompt to begin.')).toBeNull();
  });

  it('projects task creation into the task panel instead of a tool card', () => {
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

    expect(screen.queryByRole('article', { name: /Task created/ })).toBeNull();
    expect(screen.queryByText('Improve task activity')).toBeNull();
    expect(screen.queryByLabelText('Arguments')).toBeNull();
  });

  it('updates the existing task without adding another tool card', () => {
    render(
      <Transcript
        items={[
          makeTool(
            'TaskCreate',
            {
              subject: 'Improve task activity',
              description: 'Show workflow progress without diagnostic noise.',
            },
            textResult('Task #42 created successfully.'),
          ),
          makeTool(
            'TaskUpdate',
            { taskId: '42', status: 'in_progress' },
            textResult('Updated task #42 status'),
          ),
        ]}
      />,
    );

    expect(screen.queryByRole('article', { name: /Task (created|updated)/ })).toBeNull();
    expect(screen.queryByText('Improve task activity')).toBeNull();
  });

  it('does not render a completed task update as an ordinary result or options card', () => {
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

    expect(screen.queryByRole('article', { name: /Task completed/ })).toBeNull();
    expect(screen.queryByLabelText('Result')).toBeNull();
    expect(screen.queryByLabelText('Options')).toBeNull();
  });

  it('keeps a failed task update visible for diagnosis', () => {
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

  it('consumes a recognized TaskList snapshot without a tool card', () => {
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

    expect(screen.queryByRole('article', { name: /Task list/ })).toBeNull();
    expect(screen.queryByText('Design task list')).toBeNull();
    expect(screen.queryByLabelText('Result')).toBeNull();
  });

  it('consumes an empty TaskList snapshot without a tool card', () => {
    render(<Transcript items={[makeTool('TaskList', {}, textResult('No tasks found.'))]} />);

    expect(screen.queryByRole('article', { name: /Task list/ })).toBeNull();
    expect(screen.queryByText('No tasks yet.')).toBeNull();
    expect(screen.queryByText('No tasks found.')).toBeNull();
  });

  it('consumes recognized TaskGet details without a tool card', () => {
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

    expect(screen.queryByRole('article', { name: /Task details/ })).toBeNull();
    expect(screen.queryByText('Improve task activity')).toBeNull();
    expect(screen.queryByLabelText('Result')).toBeNull();
  });

  it('retains the raw fallback for unrecognized task output', () => {
    render(
      <Transcript items={[makeTool('TaskList', {}, textResult('Unexpected task payload'))]} />,
    );

    const article = screen.getByRole('article', { name: 'TaskList' });
    expect(article.classList.contains('task-call')).toBe(false);
    expect(within(article).queryByLabelText('Result')).toBeNull();
    fireEvent.click(within(article).getByRole('button', { name: 'TaskList: Show details' }));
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

    const article = screen.getByRole('article', { name: 'mystery_tool' });
    expect(within(article).queryByLabelText('Arguments')).toBeNull();
    fireEvent.click(within(article).getByRole('button', { name: 'mystery_tool: Show details' }));
    expect(within(article).getByLabelText('Arguments').textContent).toContain('"enabled": true');
    expect(within(article).getByLabelText('Result').textContent).toBe('raw failure details');
    expect(within(article).getByRole('img', { name: 'Failed' })).toBeDefined();
    expect(screen.queryByText('Failed')).toBeNull();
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
    expect(screen.getByRole('img', { name: 'Exit 1' })).toBeDefined();
    expect(screen.queryByText('Exit 1')).toBeNull();
    expect(screen.getByRole('note').textContent).toContain('Pi truncated this output');
    expect(container.querySelector('details')).toBeNull();
  });
});

describe('Transcript tool titles', () => {
  const workspace = '/home/user/worktrees/project';

  it('shows absolute tool targets relative to the workspace', () => {
    render(
      <Transcript
        cwd={workspace}
        items={[
          makeTool('read', { path: `${workspace}/src/app.ts`, offset: 10, limit: 3 }),
          makeTool('edit', {
            path: `${workspace}/src/a.ts`,
            oldText: 'const value = 1;\n',
            newText: 'const value = 2;\n',
          }),
          makeTool('write', { path: `${workspace}/notes.md`, content: '# Notes' }),
          makeTool('grep', { pattern: 'TODO', path: '/home/user/shared/lib.ts' }),
        ]}
      />,
    );

    expect(screen.getByRole('article', { name: 'Read src/app.ts:10–12' })).toBeDefined();
    expect(screen.getByRole('article', { name: 'Edit src/a.ts' })).toBeDefined();
    expect(screen.getByRole('article', { name: 'Write notes.md' })).toBeDefined();
    expect(
      screen.getByRole('article', { name: 'Search TODO in ../../shared/lib.ts' }),
    ).toBeDefined();
    expect(screen.queryByText(new RegExp(workspace))).toBeNull();
  });

  it('keeps absolute tool targets when no workspace is known', () => {
    render(<Transcript items={[makeTool('read', { path: '/tmp/a.ts' })]} />);

    expect(screen.getByRole('article', { name: 'Read /tmp/a.ts' })).toBeDefined();
  });

  it('hides the leading absolute cd wrapper from run titles', () => {
    render(
      <Transcript
        cwd={workspace}
        items={[
          makeTool('bash', { command: `cd ${workspace} && npm test` }),
          {
            id: 'bash-run',
            type: 'bash',
            command: `cd ${workspace} && npm run build`,
            output: '',
            cancelled: false,
            truncated: false,
            timestamp: 1,
          },
        ]}
      />,
    );

    expect(screen.getByRole('article', { name: 'Run npm test' })).toBeDefined();
    expect(screen.getByRole('article', { name: 'Run npm run build' })).toBeDefined();
    expect(screen.queryByText(new RegExp(workspace))).toBeNull();
  });

  it('keeps relative cd prefixes in run titles', () => {
    render(<Transcript items={[makeTool('bash', { command: 'cd packages/app && npm test' })]} />);

    expect(screen.getByRole('article', { name: 'Run cd packages/app && npm test' })).toBeDefined();
  });
});

describe('Transcript assistant messages', () => {
  it('renders reasoning as muted text outside the response bubble', () => {
    const { container } = render(
      <Transcript
        items={[
          {
            id: 'assistant',
            type: 'message',
            role: 'assistant',
            content: [
              { type: 'thinking', text: 'Weigh the two options.' },
              { type: 'text', text: 'The second option is safer.' },
            ],
            timestamp: 1,
          },
        ]}
      />,
    );

    const thinking = container.querySelector('.message-thinking');
    expect(thinking?.textContent).toBe('Weigh the two options.');
    expect(thinking?.classList.contains('assistant-content')).toBe(false);
    expect(thinking?.parentElement?.classList.contains('assistant-content')).toBe(false);

    const bubble = container.querySelector('.assistant-content');
    expect(bubble?.textContent).toBe('The second option is safer.');
    expect(bubble?.querySelector('.message-thinking')).toBeNull();
    expect(bubble?.parentElement?.classList.contains('assistant')).toBe(true);
  });

  it('keeps interleaved reasoning and response segments in content order', () => {
    const { container } = render(
      <Transcript
        items={[
          {
            id: 'assistant',
            type: 'message',
            role: 'assistant',
            content: [
              { type: 'text', text: 'First.' },
              { type: 'thinking', text: 'Reconsider.' },
              { type: 'text', text: 'Second.' },
            ],
            timestamp: 1,
          },
        ]}
      />,
    );

    const article = container.querySelector('.message.assistant');
    const kinds = Array.from(article?.children ?? [])
      .filter((child) => !child.classList.contains('message-label'))
      .map((child) => (child.classList.contains('message-thinking') ? 'thinking' : 'bubble'));
    expect(kinds).toEqual(['bubble', 'thinking', 'bubble']);
    expect(article?.textContent).toBe('First.Reconsider.Second.');
  });

  it('omits You/Pi labels for chat turns but keeps captions on non-chat entries', () => {
    const { container } = render(
      <Transcript
        items={[
          {
            id: 'user',
            type: 'message',
            role: 'user',
            content: [{ type: 'text', text: 'Hello' }],
            timestamp: 1,
          },
          {
            id: 'assistant',
            type: 'message',
            role: 'assistant',
            content: [{ type: 'text', text: 'Hi' }],
            timestamp: 2,
          },
          {
            id: 'compaction',
            type: 'message',
            role: 'compaction',
            content: [{ type: 'text', text: 'Summary' }],
            timestamp: 3,
          },
        ]}
      />,
    );

    expect(container.querySelector('.message.user .message-label')).toBeNull();
    expect(container.querySelector('.message.assistant .message-label')).toBeNull();
    expect(container.querySelector('.message.compaction .message-label')?.textContent).toBe(
      'Context compacted',
    );
    expect(screen.queryByText('You')).toBeNull();
    expect(screen.queryByText('Pi')).toBeNull();
  });
});

describe('Transcript file links', () => {
  const project = '/home/user/project';

  it('resolves relative file links against the session working directory', () => {
    const { container } = render(
      <Transcript
        cwd={project}
        items={[
          {
            id: 'assistant',
            type: 'message',
            role: 'assistant',
            content: [
              {
                type: 'text',
                text: 'Rendered [the list](docs/screenshots/list.png) and ![the shot](shot.png).',
              },
            ],
            timestamp: 1,
          },
        ]}
      />,
    );

    expect(container.querySelector('a')?.getAttribute('href')).toBe(
      `/api/files?path=docs%2Fscreenshots%2Flist.png&cwd=${encodeURIComponent(project)}`,
    );
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      `/api/files?path=shot.png&cwd=${encodeURIComponent(project)}`,
    );
  });

  it('degrades relative file links to chips when no working directory is known', () => {
    const { container } = render(
      <Transcript
        items={[
          {
            id: 'assistant',
            type: 'message',
            role: 'assistant',
            content: [{ type: 'text', text: 'Rendered [the list](docs/list.png).' }],
            timestamp: 1,
          },
        ]}
      />,
    );

    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('.file-path-chip')).toBeTruthy();
  });
});
