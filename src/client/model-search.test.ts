import { describe, expect, it } from 'vitest';

import { matchModelScore, searchModels } from './model-search';

const models = [
  { provider: 'openrouter', id: '~deepseek/deepseek-flash-latest' },
  { provider: 'openrouter', id: '~deepseek/deepseek-pro-latest' },
  { provider: 'openrouter', id: '~anthropic/claude-sonnet-latest' },
  { provider: 'openrouter', id: '~anthropic/claude-sonnet-5' },
  { provider: 'openai', id: 'gpt-test' },
];

function ids(query: string): string[] {
  return searchModels(models, query).map((model) => `${model.provider}/${model.id}`);
}

describe('matchModelScore', () => {
  it('matches every whitespace-separated term in any order', () => {
    const text = 'openrouter/~deepseek/deepseek-flash-latest';
    expect(matchModelScore(text, 'deepseek latest')).not.toBeNull();
    expect(matchModelScore(text, 'latest deepseek')).not.toBeNull();
    expect(matchModelScore(text, 'deepseek missing')).toBeNull();
  });

  it('falls back to a subsequence when no substring matches', () => {
    expect(matchModelScore('openrouter/~anthropic/claude-sonnet-5', 'sonnet5')).not.toBeNull();
    expect(matchModelScore('openrouter/~anthropic/claude-sonnet-5', 'sonnt5')).not.toBeNull();
    expect(matchModelScore('openrouter/~anthropic/claude-sonnet-5', 'sonnet9')).toBeNull();
  });

  it('is case-insensitive and ignores surrounding whitespace', () => {
    expect(
      matchModelScore('openrouter/~deepseek-flash-latest', '  DeepSeek LATEST  '),
    ).not.toBeNull();
  });

  it('treats an empty query as a match for everything', () => {
    expect(matchModelScore('anything', '   ')).toBe(0);
  });
});

describe('searchModels', () => {
  it('returns the whole catalog in order for an empty query', () => {
    expect(searchModels(models, '')).toEqual(models);
  });

  it('finds the deepseek model from "deepseek latest"', () => {
    // "pro-latest" hits the second term earlier, so it ranks first; both still match.
    expect(ids('deepseek latest')).toEqual([
      'openrouter/~deepseek/deepseek-pro-latest',
      'openrouter/~deepseek/deepseek-flash-latest',
    ]);
  });

  it('prefers substring and prefix hits over subsequence hits', () => {
    const ranked = searchModels(
      [
        { provider: 'test', id: 'a-b-c' },
        { provider: 'test', id: 'abc' },
        { provider: 'test', id: 'zzz-abc' },
      ],
      'abc',
    );
    expect(ranked.map((model) => model.id)).toEqual(['abc', 'zzz-abc', 'a-b-c']);
  });

  it('matches bare ids without the provider prefix', () => {
    expect(ids('claude sonnet')).toEqual([
      'openrouter/~anthropic/claude-sonnet-5',
      'openrouter/~anthropic/claude-sonnet-latest',
    ]);
  });

  it('returns nothing for a query that cannot match', () => {
    expect(searchModels(models, 'qwen')).toEqual([]);
  });
});
