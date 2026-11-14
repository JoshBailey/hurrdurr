// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { UserContent } from './UserContent';

const skillPrompt = `<skill name="grill-me" location="/private/path/SKILL.md">
References are relative to /private/path.

Call the Skill tool with "grilling".
</skill>

Build the mobile interface.`;

const attachmentPrompt = `<attached_files>
The user attached these local files. Use the read tool to inspect text files and supported images, or other tools as needed for other file types:
- /home/user/.local/state/hurrdurr/attachments/prompt-example/01-screenshot.png
- /home/user/.local/state/hurrdurr/attachments/prompt-example/02-notes.txt
</attached_files>

Please review these files.`;

afterEach(() => cleanup());

describe('UserContent', () => {
  it('replaces a skill payload with a compact highlighted badge', () => {
    const { container } = render(<UserContent content={[{ type: 'text', text: skillPrompt }]} />);
    expect(screen.getByLabelText('Skill invocation: grill-me')).toBeDefined();
    expect(screen.getByText('grill-me')).toBeDefined();
    expect(screen.getByText('Skill')).toBeDefined();
    expect(screen.getByText('Build the mobile interface.')).toBeDefined();
    expect(container.querySelector('.skill-invocation')).toBeTruthy();
    expect(screen.queryByText(/private\/path/)).toBeNull();
    expect(screen.queryByText(/Call the Skill tool/)).toBeNull();
  });

  it('replaces an attachment payload with compact file names and keeps the prompt', () => {
    render(<UserContent content={[{ type: 'text', text: attachmentPrompt }]} />);

    expect(screen.getByRole('list', { name: 'Attached files' })).toBeDefined();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('01-screenshot.png')).toBeDefined();
    expect(screen.getByText('02-notes.txt')).toBeDefined();
    expect(screen.getByRole('listitem', { name: 'Attachment: 02-notes.txt' })).toBeDefined();
    expect(screen.getByText('Please review these files.')).toBeDefined();
    expect(screen.queryByText(/The user attached these local files/)).toBeNull();
    expect(screen.queryByText(/prompt-example/)).toBeNull();
  });

  it('leaves skill examples inside fenced code alone', () => {
    render(
      <UserContent
        content={[{ type: 'text', text: '```xml\n<skill name="example">body</skill>\n```' }]}
      />,
    );
    expect(screen.queryByLabelText('Skill invocation: example')).toBeNull();
  });

  it('leaves attachment examples inside fenced code alone', () => {
    const { container } = render(
      <UserContent content={[{ type: 'text', text: `\`\`\`xml\n${attachmentPrompt}\n\`\`\`` }]} />,
    );

    expect(screen.queryByRole('list', { name: 'Attached files' })).toBeNull();
    expect(container.querySelector('code')?.textContent).toContain('<attached_files>');
  });
});
