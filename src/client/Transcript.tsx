import type { DisplayContent, MessageItem, TranscriptItem } from '../shared/types';
import { Markdown } from './Markdown';
import { isDedicatedSubagentItem } from './SubagentPanel';
import { isDedicatedTaskTool } from './TaskPanel';
import { BashCard, ToolCard } from './ToolCall';
import { UserContent } from './UserContent';

function Content({ content }: { content: DisplayContent[] }) {
  return content.map((block, index) =>
    block.type === 'image' ? (
      <img
        className="message-image"
        key={index}
        src={`data:${block.mimeType};base64,${block.data}`}
        alt="Session attachment"
      />
    ) : (
      <Markdown key={index} text={block.text} />
    ),
  );
}

function MessageCard({ item }: { item: MessageItem }) {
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
        <UserContent content={item.content} />
      ) : (
        <Content content={item.content} />
      )}
      {item.errorMessage && <p className="error-text">{item.errorMessage}</p>}
    </article>
  );
}

export function Transcript({ items }: { items: TranscriptItem[] }) {
  if (!items.length) {
    return <p className="empty-state">No persisted messages yet. Send a prompt to begin.</p>;
  }
  return (
    <div className="transcript">
      {items
        .filter((item) => !isDedicatedTaskTool(item) && !isDedicatedSubagentItem(item))
        .map((item) =>
          item.type === 'message' ? (
            <MessageCard item={item} key={item.id} />
          ) : item.type === 'tool' ? (
            <ToolCard tool={item} key={item.id} />
          ) : (
            <BashCard item={item} key={item.id} />
          ),
        )}
    </div>
  );
}
