import { createContext, memo, useContext, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeHighlight from 'rehype-highlight';
import remarkGfm from 'remark-gfm';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

import { resolveFileLink } from '../shared/file-links';
import { ImageViewer } from './ImageViewer';

export function CopyButton({
  getText,
  label = 'Copy code',
  copiedLabel = 'Code copied',
}: {
  getText: () => string;
  label?: string;
  copiedLabel?: string;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(getText());
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  const currentLabel = copied ? copiedLabel : label;
  return (
    <button
      className={`copy-button${copied ? ' is-copied' : ''}`}
      type="button"
      onClick={copy}
      aria-label={currentLabel}
      title={currentLabel}
    >
      <svg
        viewBox="0 0 16 16"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        aria-hidden="true"
      >
        {copied ? (
          <path d="m3.5 8.5 3 3 6-7" strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <>
            <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
            <path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" />
          </>
        )}
      </svg>
    </button>
  );
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const container = useRef<HTMLDivElement>(null);
  return (
    <div className="code-block" ref={container}>
      <CopyButton getText={() => container.current?.querySelector('pre')?.textContent ?? ''} />
      <pre>{children}</pre>
    </div>
  );
}

/**
 * Rendered when a link target cannot be served: a directory, a deleted file, an
 * unsupported scheme, or a relative path without a working directory. Showing the
 * path with a copy action beats a broken image or an anchor that cannot navigate.
 */
export function FilePathChip({
  path,
  label,
  hint,
}: {
  path: string;
  label: string;
  hint?: string;
}) {
  return (
    <span className="file-path-chip" title={path}>
      <span aria-hidden="true">📎</span>
      <span className="file-path-name">{label}</span>
      {hint && <span className="file-path-hint">{hint}</span>}
      {path && (
        <CopyButton getText={() => path} label={`Copy path: ${path}`} copiedLabel="Path copied" />
      )}
    </span>
  );
}

/**
 * Marks images rendered inside a link so they are not wrapped in another
 * interactive element (`[![shot](/tmp/a.png)](/tmp/a.png)`).
 */
const InsideLink = createContext(false);

/** Session working directory used to resolve relative links in the transcript. */
const MarkdownCwd = createContext<string | undefined>(undefined);

function MarkdownPre({ children }: { children?: ReactNode }) {
  return <CodeBlock>{children}</CodeBlock>;
}

function MarkdownAnchor({
  href,
  title,
  children,
}: {
  href?: string;
  title?: string;
  children?: ReactNode;
}) {
  const cwd = useContext(MarkdownCwd);
  // An empty target (`[]()`) is not a file reference; keep its text, skip the chip.
  if (!href?.trim()) return <>{children}</>;
  const link = resolveFileLink(href, cwd);
  if (link.kind === 'unresolvable') {
    return <FilePathChip path={link.path} label={link.label} hint="unavailable" />;
  }
  return (
    <InsideLink.Provider value>
      {/*
        Every transcript link opens in a new tab, including in-page `#fragment`
        anchors, so a click never replaces the running app and its live
        transcript stream with the target document.
      */}
      <a
        href={link.href}
        target="_blank"
        rel="noopener noreferrer"
        title={title ?? (link.kind === 'local' ? link.path : undefined)}
      >
        {children}
      </a>
    </InsideLink.Provider>
  );
}

function MarkdownImage({ src, alt, title }: { src?: string; alt?: string; title?: string }) {
  const cwd = useContext(MarkdownCwd);
  const insideLink = useContext(InsideLink);
  const [failed, setFailed] = useState(false);
  const [viewing, setViewing] = useState(false);
  // An image without a source can never render; skip it instead of showing a chip.
  if (!src?.trim()) return null;
  const link = resolveFileLink(src, cwd);

  if (link.kind === 'unresolvable') {
    return <FilePathChip path={link.path} label={link.label} hint="unavailable" />;
  }
  if (failed) {
    return (
      <FilePathChip
        path={link.kind === 'local' ? link.path : (src ?? '')}
        label={link.kind === 'local' ? link.label : (alt ?? 'image')}
        hint="unavailable"
      />
    );
  }

  const image = (
    <img
      className="message-image"
      src={link.href}
      alt={alt ?? ''}
      title={title}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
  // A remote image is just an image, and a nested image inherits the parent link.
  if (insideLink || link.kind === 'external') return image;
  return (
    <>
      <button
        className="markdown-image-button"
        type="button"
        aria-label={alt ? `Open image: ${alt}` : 'Open image full screen'}
        aria-haspopup="dialog"
        onClick={() => setViewing(true)}
      >
        {image}
      </button>
      {viewing &&
        createPortal(
          <ImageViewer src={link.href} alt={alt ?? 'Image'} onClose={() => setViewing(false)} />,
          document.body,
        )}
    </>
  );
}

// Module-level so React keeps these component types stable across renders; inline
// overrides would remount every image and discard open viewers and error state.
const MARKDOWN_COMPONENTS: Components = {
  pre: MarkdownPre,
  a: MarkdownAnchor,
  img: MarkdownImage,
};

/**
 * `cwd` is the session working directory used to resolve relative links such as
 * `docs/screenshots/list.png`. Remote URLs are untouched; host paths go through
 * `/api/files`, and anything unservable becomes a path chip.
 *
 * Memoized on `text` and `cwd`: a transcript refresh re-renders the whole list, and
 * remark/rehype/highlight.js parsing is the most expensive part of that render.
 */
export const Markdown = memo(function Markdown({ text, cwd }: { text: string; cwd?: string }) {
  return (
    <MarkdownCwd.Provider value={cwd}>
      <div className="markdown">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[
            [
              rehypeHighlight,
              {
                detect: true,
                ignoreMissing: true,
                languages: {
                  bash,
                  css,
                  diff,
                  go,
                  javascript,
                  json,
                  markdown,
                  python,
                  rust,
                  sql,
                  typescript,
                  xml,
                  yaml,
                },
              },
            ],
          ]}
          // URL decisions happen in the `a` and `img` overrides below, which need the
          // raw target to build a chip. Every override produces either a whitelisted
          // external URL, a `/api/files` URL, or no attribute at all.
          urlTransform={(url) => url}
          components={MARKDOWN_COMPONENTS}
        >
          {text}
        </ReactMarkdown>
      </div>
    </MarkdownCwd.Provider>
  );
});
