// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Markdown } from './Markdown';

afterEach(() => cleanup());

const PROJECT = '/home/user/project';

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

describe('Markdown file links', () => {
  it('serves absolute images from the file endpoint and opens a viewer', () => {
    const { container } = render(<Markdown text={'![shot](/tmp/shot.png)'} />);

    const image = container.querySelector('img');
    expect(image?.getAttribute('src')).toBe('/api/files?path=%2Ftmp%2Fshot.png');
    expect(image?.getAttribute('loading')).toBe('lazy');
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Open image: shot' }));
    expect(document.querySelector('.image-viewer')).toBeTruthy();
  });

  it('resolves relative links and images against the session working directory', () => {
    const { container } = render(
      <Markdown
        cwd={PROJECT}
        text={'[list](docs/screenshots/list.png)\n\n![list](docs/screenshots/list.png)'}
      />,
    );

    expect(container.querySelector('a')?.getAttribute('href')).toBe(
      `/api/files?path=docs%2Fscreenshots%2Flist.png&cwd=${encodeURIComponent(PROJECT)}`,
    );
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      `/api/files?path=docs%2Fscreenshots%2Flist.png&cwd=${encodeURIComponent(PROJECT)}`,
    );
  });

  it('routes file URLs through the endpoint', () => {
    const { container } = render(<Markdown text={'[report](file:///tmp/report.md)'} />);

    expect(container.querySelector('a')?.getAttribute('href')).toBe(
      '/api/files?path=%2Ftmp%2Freport.md',
    );
  });

  it('degrades relative links without a working directory to a path chip', () => {
    const { container } = render(<Markdown text={'[list](docs/list.png)'} />);

    expect(container.querySelector('a')).toBeNull();
    expect(screen.getByText('list.png')).toBeTruthy();
    expect(container.querySelector('.file-path-chip')?.getAttribute('title')).toBe('docs/list.png');
  });

  it('never renders anchors for unsupported schemes or home paths', () => {
    const { container } = render(
      <Markdown
        text={'[a](javascript:alert(1))\n\n[b](~/shot.png)\n\n[c](data:text/html;base64,AAA)'}
      />,
    );

    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelectorAll('.file-path-chip')).toHaveLength(3);
  });

  it('keeps remote, anchor, and inline data images working', () => {
    const { container } = render(
      <Markdown
        text={
          '[docs](https://example.com/docs)\n\n[top](#section)\n\n![inline](data:image/png;base64,iVBORw0KGgo=)'
        }
      />,
    );

    const [external, anchor] = Array.from(container.querySelectorAll('a'));
    expect(external?.getAttribute('href')).toBe('https://example.com/docs');
    expect(external?.getAttribute('target')).toBe('_blank');
    expect(external?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(anchor?.getAttribute('href')).toBe('#section');
    expect(anchor?.getAttribute('target')).toBe('_blank');
    expect(anchor?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      'data:image/png;base64,iVBORw0KGgo=',
    );
  });

  it('falls back to a chip when an image cannot be loaded', () => {
    const { container } = render(<Markdown text={'![missing](/tmp/missing.png)'} />);

    fireEvent.error(container.querySelector('img')!);

    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('missing.png')).toBeTruthy();
    expect(screen.getByText('unavailable')).toBeTruthy();
  });

  it('copies an unavailable path to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    render(<Markdown text={'[gone](docs/gone.md)'} />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy path: docs/gone.md' }));

    expect(writeText).toHaveBeenCalledWith('docs/gone.md');
  });

  it('does not nest a button inside a linked image', () => {
    const { container } = render(<Markdown text={'[![shot](/tmp/shot.png)](/tmp/shot.png)'} />);

    const anchor = container.querySelector('a');
    expect(anchor?.getAttribute('href')).toBe('/api/files?path=%2Ftmp%2Fshot.png');
    expect(anchor?.querySelector('button')).toBeNull();
    expect(anchor?.querySelector('img')).toBeTruthy();
  });
});

describe('Markdown state stability', () => {
  it('keeps a viewer open when the transcript re-renders', () => {
    const { rerender } = render(<Markdown text={'![shot](/tmp/shot.png)'} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open image: shot' }));
    expect(document.querySelector('.image-viewer')).toBeTruthy();

    rerender(<Markdown text={'![shot](/tmp/shot.png)\n\nNew text from the next message.'} />);

    expect(document.querySelector('.image-viewer')).toBeTruthy();
  });

  it('keeps an errored image as a chip when the transcript re-renders', () => {
    const { container, rerender } = render(<Markdown text={'![missing](/tmp/missing.png)'} />);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')).toBeNull();

    rerender(<Markdown text={'![missing](/tmp/missing.png)\n\nMore output.'} />);

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('.file-path-chip')).toBeTruthy();
  });

  it('portals the image viewer out of the markdown paragraph', () => {
    const { container } = render(<Markdown text={'![shot](/tmp/shot.png)'} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open image: shot' }));

    const dialog = document.querySelector('dialog.image-viewer');
    expect(dialog?.parentElement).toBe(document.body);
    expect(container.querySelector('p dialog')).toBeNull();
  });

  it('renders empty link targets as plain text', () => {
    const { container } = render(<Markdown text={'An [empty]() link and an ![]() image.'} />);

    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('.file-path-chip')).toBeNull();
    expect(container.textContent).toContain('empty');
  });
});
