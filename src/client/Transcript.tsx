import { diffLines } from 'diff';
import { useState } from 'react';

import type {
  BashItem,
  DisplayContent,
  MessageItem,
  ToolItem,
  TranscriptItem,
} from '../shared/types';
import { Markdown } from './Markdown';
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

function UnifiedDiff({ diff }: { diff: string }) {
  return (
    <pre className="diff-view" aria-label="Diff">
      {diff.split('\n').map((line, index) => {
        const kind = line.startsWith('+')
          ? 'added'
          : line.startsWith('-')
            ? 'removed'
            : line.startsWith('@@')
              ? 'hunk'
              : '';
        return (
          <div className={`diff-line ${kind}`} key={index}>
            {line || ' '}
          </div>
        );
      })}
    </pre>
  );
}

function ChangedText({ oldText, newText }: { oldText: string; newText: string }) {
  const parts = diffLines(oldText, newText);
  return (
    <pre className="diff-view" aria-label="Changes">
      {parts.flatMap((part, partIndex) =>
        part.value
          .replace(/\n$/, '')
          .split('\n')
          .map((line, lineIndex) => (
            <div
              className={`diff-line ${part.added ? 'added' : part.removed ? 'removed' : ''}`}
              key={`${partIndex}-${lineIndex}`}
            >
              {part.added ? '+ ' : part.removed ? '- ' : '  '}
              {line}
            </div>
          )),
      )}
    </pre>
  );
}

function ToolDiff({ tool }: { tool: ToolItem }) {
  const details = tool.details as { diff?: unknown; diffText?: unknown } | undefined;
  const diff = typeof details?.diff === 'string' ? details.diff : details?.diffText;
  if (typeof diff === 'string') return <UnifiedDiff diff={diff} />;
  const oldText = tool.arguments.oldText;
  const newText = tool.arguments.newText;
  if (typeof oldText === 'string' && typeof newText === 'string') {
    return <ChangedText oldText={oldText} newText={newText} />;
  }
  return null;
}

function ToolCard({ tool }: { tool: ToolItem }) {
  const [open, setOpen] = useState(false);
  return (
    <article className={`tool-card ${tool.status}`}>
      <button className="tool-heading" type="button" onClick={() => setOpen(!open)}>
        <span className="tool-chevron">{open ? '▾' : '▸'}</span>
        <strong>{tool.name}</strong>
        <span className="tool-status">{tool.status}</span>
      </button>
      {open && (
        <div className="tool-body">
          <ToolDiff tool={tool} />
          <details>
            <summary>Arguments</summary>
            <pre>{JSON.stringify(tool.arguments, null, 2)}</pre>
          </details>
          {tool.result?.length ? (
            <section className="tool-result">
              <h4>Result</h4>
              <Content content={tool.result} />
            </section>
          ) : null}
        </div>
      )}
    </article>
  );
}

function BashCard({ item }: { item: BashItem }) {
  return (
    <article className="tool-card">
      <details>
        <summary>
          bash · exit {item.exitCode ?? 'pending'}
          {item.cancelled ? ' · cancelled' : ''}
        </summary>
        <pre>$ {item.command}</pre>
        <pre>{item.output}</pre>
      </details>
    </article>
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
      {items.map((item) =>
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
