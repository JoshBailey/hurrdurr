import { describe, expect, it } from 'vitest';

import { parseModelTable } from './pi-models';

describe('parseModelTable', () => {
  it('reads provider and model columns from the Pi listing', () => {
    const output = [
      'provider    model                          context  max-out  thinking  images',
      'openrouter  anthropic/claude-sonnet-5      1M       128K     yes       yes   ',
      'openrouter  z-ai/glm-latest                1M       943.7K   yes       no    ',
      '',
    ].join('\n');

    expect(parseModelTable(output)).toEqual([
      { provider: 'openrouter', id: 'anthropic/claude-sonnet-5' },
      { provider: 'openrouter', id: 'z-ai/glm-latest' },
    ]);
  });

  it('ignores noise, header rows, incomplete rows, and duplicates', () => {
    const output = [
      'Checking for model catalog updates…',
      'provider model',
      'openrouter anthropic/claude-sonnet-5',
      'openrouter anthropic/claude-sonnet-5',
      'openrouter',
    ].join('\n');

    expect(parseModelTable(output)).toEqual([
      { provider: 'openrouter', id: 'anthropic/claude-sonnet-5' },
    ]);
  });

  it('returns no models for empty output', () => {
    expect(parseModelTable('')).toEqual([]);
  });
});
