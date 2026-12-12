import type { ModelInfo } from '../shared/types';

/**
 * Score one `provider/id` string against a free-text query.
 *
 * Whitespace separates terms, every term must match, and terms may arrive in any order.
 * A term prefers a plain substring; otherwise it falls back to a subsequence match so
 * "sonnet5" still finds "sonnet-5". Earlier and word-boundary hits score higher, which
 * keeps exact prefixes at the top of the list.
 */
export function matchModelScore(text: string, query: string): number | null {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 0;
  const haystack = text.toLowerCase();
  let score = 0;
  for (const token of tokens) {
    const index = haystack.indexOf(token);
    if (index >= 0) {
      score += 100 - Math.min(index, 80);
      if (index === 0 || /[/\-_.~]/.test(haystack[index - 1] ?? '')) score += 20;
      continue;
    }
    const subsequence = subsequenceScore(haystack, token);
    if (subsequence === null) return null;
    score += subsequence;
  }
  return score;
}

/** Reward compact, early subsequence hits and reject fragmented misses. */
function subsequenceScore(haystack: string, token: string): number | null {
  let position = 0;
  let first = -1;
  let gaps = 0;
  let previous = -1;
  for (let index = 0; index < haystack.length && position < token.length; index += 1) {
    if (haystack[index] !== token[position]) continue;
    if (first < 0) first = index;
    if (previous >= 0) gaps += index - previous - 1;
    previous = index;
    position += 1;
  }
  if (position < token.length) return null;
  return 40 - Math.min(gaps, 25) - Math.min(first, 15);
}

/**
 * Filter and rank the catalog for the model picker. An empty query keeps Pi's catalog
 * order so opening the list shows every selectable model.
 */
export function searchModels(models: ModelInfo[], query: string): ModelInfo[] {
  const trimmed = query.trim();
  if (!trimmed) return models;
  return models
    .map((model) => ({ model, score: matchModelScore(`${model.provider}/${model.id}`, trimmed) }))
    .filter((entry): entry is { model: ModelInfo; score: number } => entry.score !== null)
    .sort(
      (left, right) =>
        right.score - left.score ||
        left.model.provider.localeCompare(right.model.provider) ||
        left.model.id.localeCompare(right.model.id),
    )
    .map((entry) => entry.model);
}
