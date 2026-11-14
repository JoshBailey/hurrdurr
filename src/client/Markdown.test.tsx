// @vitest-environment jsdom

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Markdown } from './Markdown';

describe('Markdown', () => {
  it('renders formatted markdown and code copy controls', () => {
    const { container } = render(<Markdown text={'**bold**\n\n```ts\nconst answer = 42;\n```'} />);
    expect(screen.getByText('bold').tagName).toBe('STRONG');
    const copyButton = screen.getByRole('button', { name: 'Copy code' });
    expect(copyButton.textContent).toBe('');
    expect(copyButton.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('code')).toBeTruthy();
  });

  it('does not inject raw HTML', () => {
    const { container } = render(<Markdown text={'<img src="x" onerror="alert(1)">'} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
  });
});
