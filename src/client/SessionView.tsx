import { useEffect, useRef, useState } from 'react';

import type { SessionDetail, SessionSummary } from '../shared/types';
import { api } from './api';
import { STATUS_DESCRIPTIONS, StatusBadge } from './StatusBadge';
import { Transcript } from './Transcript';

const number = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

function Stats({ detail }: { detail?: SessionDetail }) {
  if (!detail) return null;
  const { model, thinkingLevel, usage } = detail.stats;
  return (
    <div className="stats-bar">
      <span title={model}>{model ?? 'Default model'}</span>
      {thinkingLevel && <span>{thinkingLevel}</span>}
      <span title={`${usage.totalTokens.toLocaleString()} total tokens`}>
        {number.format(usage.totalTokens)} tok
      </span>
      <span title={`$${usage.cost.toFixed(6)} total cost`}>${usage.cost.toFixed(3)}</span>
    </div>
  );
}

function ApprovalPanel({
  detail,
  session,
  busy,
  onKeys,
}: {
  detail: SessionDetail;
  session: SessionSummary;
  busy: boolean;
  onKeys: (keys: string[]) => void;
}) {
  if (!detail.approval) return null;
  const keys = ['1', '2', '3', '4', 'y', 'n', 'up', 'down', 'enter', 'esc'];
  return (
    <section className="approval-panel" aria-label="Approval or question dialog">
      <div className="approval-title">
        <strong>{session.status === 'blocked' ? 'Input required' : 'Terminal fallback'}</strong>
        <span>Review before sending keys</span>
      </div>
      <pre>{detail.approval.text}</pre>
      <div className="key-grid">
        {keys.map((key) => (
          <button type="button" key={key} onClick={() => onKeys([key])} disabled={busy}>
            {key === 'enter' ? 'Enter' : key === 'esc' ? 'Esc' : key}
          </button>
        ))}
      </div>
    </section>
  );
}

export function SessionView({
  summary,
  detail,
  busy,
  onBack,
  onRefresh,
  onChanged,
  onClosed,
  onResume,
  onError,
}: {
  summary: SessionSummary;
  detail?: SessionDetail;
  busy: boolean;
  onBack: () => void;
  onRefresh: () => Promise<void>;
  onChanged: () => Promise<void>;
  onClosed: () => void;
  onResume: (path: string) => void;
  onError: (error: unknown) => void;
}) {
  const [prompt, setPrompt] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const isLive = summary.kind === 'live';
  const canPrompt = isLive && (summary.status === 'idle' || summary.status === 'done');

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (stickToBottom.current) element.scrollTop = element.scrollHeight;
  }, [detail]);

  const run = async (action: () => Promise<unknown>, refresh = true): Promise<boolean> => {
    setActionBusy(true);
    try {
      await action();
      if (refresh) await onChanged();
      return true;
    } catch (error) {
      onError(error);
      return false;
    } finally {
      setActionBusy(false);
    }
  };
  const send = async () => {
    const text = prompt.trim();
    if (!text || !canPrompt || actionBusy) return;
    setPrompt('');
    await run(() => api.prompt(summary, text));
  };
  const close = async () => {
    if (!window.confirm(`Close “${summary.name}”? This terminates its Herdr pane.`)) return;
    const closed = await run(() => api.close(summary), false);
    if (closed) onClosed();
  };

  return (
    <main className="session-view">
      <header className="session-header">
        <button
          className="icon-button"
          type="button"
          onClick={onBack}
          aria-label="Back to sessions"
        >
          ←
        </button>
        <button className="session-title" type="button" onClick={() => void onRefresh()}>
          <strong>{summary.name}</strong>
          <span>
            {summary.cwd || 'Unknown directory'}
            {summary.workspaceLabel ? ` · ${summary.workspaceLabel}` : ''}
          </span>
        </button>
        {isLive ? (
          <>
            <button
              className="icon-button"
              type="button"
              onClick={() => void run(() => api.stop(summary))}
              disabled={actionBusy}
              aria-label="Stop current turn"
              title="Stop current turn"
            >
              ■
            </button>
            <button
              className="icon-button close-session-button"
              type="button"
              onClick={close}
              disabled={actionBusy}
              aria-label="Close session"
              title="Close session"
            >
              ×
            </button>
          </>
        ) : (
          <button
            className="secondary-button header-resume"
            type="button"
            disabled={busy || actionBusy || !summary.path}
            onClick={() => summary.path && onResume(summary.path)}
          >
            Resume
          </button>
        )}
      </header>
      {isLive && (
        <div
          className={`session-status-banner ${summary.status ?? 'unknown'}`}
          role="status"
          aria-live="polite"
        >
          <StatusBadge status={summary.status ?? 'unknown'} large />
          <span className="status-description">
            {STATUS_DESCRIPTIONS[summary.status ?? 'unknown']}
          </span>
        </div>
      )}
      <Stats detail={detail} />
      <div
        className="conversation-scroll"
        ref={scrollRef}
        onScroll={(event) => {
          const element = event.currentTarget;
          stickToBottom.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < 100;
        }}
      >
        {!detail ? (
          <p className="empty-state">Loading transcript…</p>
        ) : (
          <Transcript items={detail.items} />
        )}
      </div>
      {detail && isLive && (
        <ApprovalPanel
          detail={detail}
          session={summary}
          busy={actionBusy}
          onKeys={(keys) => void run(() => api.keys(summary, keys))}
        />
      )}
      {isLive && (
        <div className="composer-wrap">
          <div className="composer">
            <textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void send();
                }
              }}
              placeholder={canPrompt ? 'Message Pi…' : `Pi is ${summary.status ?? 'unavailable'}`}
              aria-label="Message Pi"
              rows={1}
              disabled={!canPrompt || actionBusy}
            />
            <button
              className="send-button"
              type="button"
              onClick={() => void send()}
              disabled={!prompt.trim() || !canPrompt || actionBusy}
              aria-label="Send prompt"
            >
              ↑
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
