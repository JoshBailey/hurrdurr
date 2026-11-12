// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { UserContent } from './UserContent';

const skillPrompt = `<skill name="grill-me" location="/private/path/SKILL.md">
References are relative to /private/path.

Call the Skill tool with "grilling".
</skill>

Build the mobile interface.`;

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

  it('leaves skill examples inside fenced code alone', () => {
    render(
      <UserContent
        content={[{ type: 'text', text: '```xml\n<skill name="example">body</skill>\n```' }]}
      />,
    );
    expect(screen.queryByLabelText('Skill invocation: example')).toBeNull();
  });
});
