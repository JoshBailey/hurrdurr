import { memo } from 'react';

import { transcriptImageUrl } from '../shared/images';
import type { DisplayContent, MessageItem, TranscriptItem } from '../shared/types';
import { Markdown } from './Markdown';
import { isDedicatedSubagentItem } from './SubagentPanel';
import { isDedicatedTaskTool } from './TaskPanel';
import { BashCard, ToolCard } from './ToolCall';
import { UserContent } from './UserContent';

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
    ) : (
      <Markdown key={index} text={block.text} cwd={cwd} />
    ),
  );
}

// Items keep their identity across refreshes (see transcript-items.ts), so memoizing here
// is what stops a live session from re-parsing every Markdown block on each update.
const MessageCard = memo(function MessageCard({ item, cwd }: { item: MessageItem; cwd?: string }) {
  const label =
    item.role === 'user'
      ? 'You'
      : item.role === 'assistant'
        ? 'Pi'
        : item.role === 'compaction'
          ? 'Context compacted'
          : item.role === 'branchSummary'
            ? 'Branch summary'
            : (item.customType ?? 'Extension');
  return (
    <article className={`message ${item.role}`}>
      <div className="message-label">{label}</div>
      {item.role === 'user' ? (
        <UserContent content={item.content} cwd={cwd} />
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
