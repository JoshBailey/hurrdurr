import type { SessionDetail, TranscriptItem } from '../shared/types';

function sameItem(previous: TranscriptItem | undefined, next: TranscriptItem): boolean {
  if (!previous || previous.id !== next.id || previous.type !== next.type) return false;
  // Items are small once images are references rather than inline bytes, so a structural
  // comparison is cheaper than re-rendering a tool card or re-parsing its Markdown.
  return JSON.stringify(previous) === JSON.stringify(next);
}

/**
 * Reuses transcript item objects that did not change between two reads of the same session.
 *
 * Every refresh builds a brand-new items array, so memoized cards would re-render even when
 * a single tool result changed. Keeping the reference stable for unchanged items — and the
 * array itself when nothing changed at all — is what makes the memoization effective.
 */
export function withStableItems(
  previous: SessionDetail | undefined,
  next: SessionDetail,
): SessionDetail {
  if (!previous || previous.summary.id !== next.summary.id) return next;
  const items = next.items.map((item, index) => {
    const old = previous.items[index];
    return sameItem(old, item) ? old! : item;
  });
  const unchanged =
    items.length === previous.items.length &&
    items.every((item, index) => item === previous.items[index]);
  return { ...next, items: unchanged ? previous.items : items };
}
