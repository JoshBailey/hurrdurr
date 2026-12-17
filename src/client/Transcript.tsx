import { memo } from 'react';

import { transcriptImageUrl } from '../shared/images';
import type {
  DisplayContent,
  ImageContent,
  MessageItem,
  TextContent,
  TranscriptItem,
} from '../shared/types';
import { Markdown } from './Markdown';
import { isDedicatedSubagentItem } from './SubagentPanel';
import { isDedicatedTaskTool } from './TaskPanel';
import { BashCard, ToolCard } from './ToolCall';
import { UserContent } from './UserContent';

/** Reasoning renders outside the response bubble; everything here sits inside it. */
type BubbleBlock = TextContent | ImageContent;

type AssistantSegment =
  { kind: 'thinking'; text: string } | { kind: 'content'; blocks: BubbleBlock[] };

function ThinkingText({ text, cwd }: { text: string; cwd?: string }) {
  return (
    <div className="message-thinking">
      <Markdown text={text} cwd={cwd} />
    </div>
  );
}

function Content({ content, cwd }: { content: DisplayContent[]; cwd?: string }) {
  return content.map((block, index) =>
    block.type === 'image' ? (
      <img
        className="message-image"
        key={index}
        src={transcriptImageUrl(block.imageId)}
        alt="Session attachment"
        loading="lazy"
        decoding="async"
      />
    ) : block.type === 'thinking' ? (
      <ThinkingText key={index} text={block.text} cwd={cwd} />
    ) : (
      <Markdown key={index} text={block.text} cwd={cwd} />
    ),
  );
}

/**
 * Splits an assistant message into muted reasoning and response bubbles.
 *
 * Pi appends thinking blocks before the answer, but a model may interleave them, so the
 * segments are emitted in content order instead of moving all reasoning to the top.
 */
function AssistantContent({ content, cwd }: { content: DisplayContent[]; cwd?: string }) {
  const segments: AssistantSegment[] = [];
  let pending: BubbleBlock[] = [];
  const flush = () => {
    if (!pending.length) return;
    segments.push({ kind: 'content', blocks: pending });
    pending = [];
  };

  for (const block of content) {
    if (block.type === 'thinking') {
      flush();
      segments.push({ kind: 'thinking', text: block.text });
      continue;
    }
    pending.push(block);
  }
  flush();

  return segments.map((segment, index) =>
    segment.kind === 'thinking' ? (
      <ThinkingText key={index} text={segment.text} cwd={cwd} />
    ) : (
      <div className="assistant-content" key={index}>
        <Content content={segment.blocks} cwd={cwd} />
      </div>
    ),
  );
}

// Items keep their identity across refreshes (see transcript-items.ts), so memoizing here
// is what stops a live session from re-parsing every Markdown block on each update.
const MessageCard = memo(function MessageCard({ item, cwd }: { item: MessageItem; cwd?: string }) {
  // User and assistant bubbles already read as chat turns; only non-chat transcript
  // entries need a role caption so their origin stays clear.
  const label =
    item.role === 'compaction'
      ? 'Context compacted'
      : item.role === 'branchSummary'
        ? 'Branch summary'
        : item.role === 'custom'
          ? (item.customType ?? 'Extension')
          : undefined;
  return (
    <article className={`message ${item.role}`} data-role={item.role}>
      {label && <div className="message-label">{label}</div>}
      {item.role === 'user' ? (
        <UserContent content={item.content} cwd={cwd} />
      ) : item.role === 'assistant' ? (
        <AssistantContent content={item.content} cwd={cwd} />
      ) : (
        <Content content={item.content} cwd={cwd} />
      )}
      {item.errorMessage && <p className="error-text">{item.errorMessage}</p>}
    </article>
  );
});

export function Transcript({ items, cwd }: { items: TranscriptItem[]; cwd?: string }) {
  if (!items.length) {
    return <p className="empty-state">No persisted messages yet. Send a prompt to begin.</p>;
  }
  return (
    <div className="transcript">
      {items
        .filter((item) => !isDedicatedTaskTool(item) && !isDedicatedSubagentItem(item))
        .map((item) =>
          item.type === 'message' ? (
            <MessageCard item={item} cwd={cwd} key={item.id} />
          ) : item.type === 'tool' ? (
            <ToolCard tool={item} cwd={cwd} key={item.id} />
          ) : (
            <BashCard item={item} key={item.id} />
          ),
        )}
    </div>
  );
}
