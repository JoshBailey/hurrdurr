// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { ToolItem } from '../shared/types';
import { Transcript } from './Transcript';

const tool: ToolItem = {
  id: 'tool-1',
  type: 'tool',
  callId: 'call-1',
  name: 'edit',
  arguments: { oldText: 'const value = 1;\n', newText: 'const value = 2;\n' },
  timestamp: 1,
  status: 'completed',
  result: [{ type: 'text', text: 'Applied' }],
};

describe('Transcript', () => {
  it('keeps tools collapsed and renders edit diffs when expanded', () => {
    render(<Transcript items={[tool]} />);
    expect(screen.queryByText('Arguments')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /edit/ }));
    expect(screen.getByText('Arguments')).toBeDefined();
    expect(screen.getByText('- const value = 1;')).toBeDefined();
    expect(screen.getByText('+ const value = 2;')).toBeDefined();
  });
});
