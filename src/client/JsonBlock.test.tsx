// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { JsonBlock } from './JsonBlock';

afterEach(() => cleanup());

describe('JsonBlock', () => {
  it('keeps small values inline with typed keys and values', () => {
    render(
      <JsonBlock
        value={{ query: 'pi sessions', numResults: 2, exact: true, cursor: null }}
        label="Options"
      />,
    );

    const tree = screen.getByLabelText('Options');
    expect(tree.textContent).toBe(
      '"query": "pi sessions""numResults": 2"exact": true"cursor": null',
    );
    expect(tree.querySelector('.json-key')).not.toBeNull();
    expect(tree.querySelector('.json-string')?.textContent).toBe('"pi sessions"');
    expect(tree.querySelector('.json-boolean')?.textContent).toBe('true');
  });

  it('folds nested containers behind a countable summary', () => {
    render(
      <JsonBlock
        value={{
          path: 'src/App.tsx',
          edits: [
            { oldText: 'a'.repeat(60), newText: 'b'.repeat(60) },
            { oldText: 'c', newText: 'd' },
          ],
        }}
        label="Arguments"
      />,
    );

    const tree = screen.getByLabelText('Arguments');
    expect(tree.textContent).toContain('"path": "src/App.tsx"');
    expect(tree.textContent).toContain('[…]');
    expect(tree.textContent).toContain('2 items');
    // Small second edit stays inline; the large one is folded away.
    expect(tree.textContent).toContain('"1": { "oldText": "c", "newText": "d" }');

    const folded = tree.querySelector('details');
    expect(folded?.open).toBe(false);
    expect(tree.querySelectorAll('.json-node')).toHaveLength(2);
  });

  it('caps long entry lists and reveals the rest on demand', () => {
    const value = Object.fromEntries(
      Array.from({ length: 14 }, (_, index) => [`key${index}`, index]),
    );
    render(<JsonBlock value={value} label="Arguments" />);

    const tree = screen.getByLabelText('Arguments');
    expect(tree.textContent).not.toContain('"key13"');
    fireEvent.click(screen.getByRole('button', { name: 'Show all 14' }));
    expect(tree.textContent).toContain('"key13": 13');
    expect(screen.getByRole('button', { name: 'Show first 10' })).toBeDefined();
  });

  it('offers the raw JSON for copying', () => {
    render(<JsonBlock value={{ mode: 'raw' }} label="Options" />);

    expect(screen.getByRole('button', { name: 'Copy code' })).toBeDefined();
  });
});
