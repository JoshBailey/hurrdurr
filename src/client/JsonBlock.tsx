import { useId, useState } from 'react';

import { CopyButton } from './Markdown';

/**
 * Renders JSON arguments, options, and metadata as a readable tree instead of a raw dump:
 * typed values are colored, nested containers fold behind a summary, and long lists are
 * capped. Values below the size threshold stay inline so small payloads read as one line.
 */
const INLINE_CONTAINER_CHARS = 72;
const VISIBLE_ENTRIES = 10;

interface JsonEntry {
  name: string;
  value: unknown;
}

function isContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  return typeof value === 'object' && value !== null;
}

function entriesOf(value: unknown): JsonEntry[] {
  if (Array.isArray(value)) {
    return value.map((item, index) => ({ name: String(index), value: item }));
  }
  if (isContainer(value)) {
    return Object.entries(value).map(([name, item]) => ({ name, value: item }));
  }
  return [];
}

function countLabel(value: unknown): string {
  const count = entriesOf(value).length;
  const noun = Array.isArray(value) ? 'item' : 'key';
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

/** Single-line JSON that stays readable: `{ "a": 1, "b": [2, 3] }`. */
function inlineJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(inlineJson).join(', ')}]`;
  if (isContainer(value)) {
    const entries = Object.entries(value);
    if (!entries.length) return '{}';
    const body = entries.map(([name, item]) => `${JSON.stringify(name)}: ${inlineJson(item)}`);
    return `{ ${body.join(', ')} }`;
  }
  return JSON.stringify(value) ?? 'null';
}

function folds(value: unknown): boolean {
  return isContainer(value) && (JSON.stringify(value)?.length ?? 0) > INLINE_CONTAINER_CHARS;
}

function depthStyle(depth: number) {
  return { paddingLeft: `${depth * 12}px` };
}

function Primitive({ value }: { value: unknown }) {
  const kind =
    typeof value === 'string'
      ? 'string'
      : typeof value === 'number'
        ? 'number'
        : typeof value === 'boolean'
          ? 'boolean'
          : 'null';
  return <span className={`json-value json-${kind}`}>{JSON.stringify(value) ?? 'null'}</span>;
}

function JsonKey({ name }: { name: string }) {
  return <span className="json-key">{JSON.stringify(name)}</span>;
}

function JsonNode({ name, value, depth }: JsonEntry & { depth: number }) {
  if (!folds(value)) {
    return (
      <div className="json-row" style={depthStyle(depth)}>
        <JsonKey name={name} />
        <span className="json-punct">: </span>
        {isContainer(value) ? (
          <span className="json-inline">{inlineJson(value)}</span>
        ) : (
          <Primitive value={value} />
        )}
      </div>
    );
  }
  return (
    <details className="json-node" style={depthStyle(depth)}>
      <summary className="json-row">
        <JsonKey name={name} />
        <span className="json-punct">: </span>
        <span className="json-bracket">{Array.isArray(value) ? '[…]' : '{…}'}</span>
        <span className="json-count">{countLabel(value)}</span>
      </summary>
      <JsonEntries value={value} depth={depth + 1} />
    </details>
  );
}

function JsonEntries({ value, depth }: { value: unknown; depth: number }) {
  const [expanded, setExpanded] = useState(false);
  const rowsId = useId();
  const entries = entriesOf(value);
  const collapsible = entries.length > VISIBLE_ENTRIES;
  const visible = collapsible && !expanded ? entries.slice(0, VISIBLE_ENTRIES) : entries;
  if (!entries.length) {
    return (
      <div className="json-row json-empty" style={depthStyle(depth)}>
        {Array.isArray(value) ? '[]' : '{}'}
      </div>
    );
  }
  return (
    <div className="json-entries">
      <div className="json-rows" id={rowsId}>
        {visible.map((entry) => (
          <JsonNode key={entry.name} name={entry.name} value={entry.value} depth={depth} />
        ))}
      </div>
      {collapsible && (
        <button
          className="json-more"
          type="button"
          aria-controls={rowsId}
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? `Show first ${VISIBLE_ENTRIES}` : `Show all ${entries.length}`}
        </button>
      )}
    </div>
  );
}

export function JsonBlock({ value, label }: { value: unknown; label: string }) {
  const raw = JSON.stringify(value, null, 2) ?? 'undefined';
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    data = undefined;
  }
  return (
    <div className="tool-json">
      <CopyButton getText={() => raw} />
      <div className="tool-scroll json-tree" role="group" tabIndex={0} aria-label={label}>
        {!isContainer(data) ? (
          <div className="json-row">
            {data === undefined ? (
              <span className="json-value json-null">undefined</span>
            ) : (
              <Primitive value={data} />
            )}
          </div>
        ) : (
          <JsonEntries value={data} depth={0} />
        )}
      </div>
    </div>
  );
}
