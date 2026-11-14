import { useEffect, useRef, useState } from 'react';

import type { ContextUsage, SessionDetail, SessionSummary } from '../shared/types';
import { api } from './api';
import { SessionDiffView } from './SessionDiffView';
import { SubmitButton } from './SubmitButton';
import { TaskPanel } from './TaskPanel';
import { Transcript } from './Transcript';

const number = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

function ContextMeter({ usage }: { usage: ContextUsage }) {
  const { tokens, contextWindow, percent } = usage;
  const windowLabel = number.format(contextWindow);
  if (tokens === null || percent === null) {
    return (
      <div
        className="context-stat context-unknown"
        title={`Context usage is pending Pi's next response after compaction · ${contextWindow.toLocaleString()}-token window`}
      >
        Ctx ?/{windowLabel}
      </div>
    );
  }

  const description = `${tokens.toLocaleString()} of ${contextWindow.toLocaleString()} context tokens (${percent.toFixed(1)}%)`;
  const tone = percent >= 95 ? 'context-critical' : percent >= 80 ? 'context-warning' : '';
  return (
    <div className={`context-stat ${tone}`} title={description}>
      <progress
        max={100}
        value={Math.min(100, Math.max(0, percent))}
        aria-label="Context window consumption"
        aria-valuetext={description}
      />
      Ctx {Math.round(percent)}% · {number.format(tokens)}/{windowLabel}
    </div>
  );
}

function Stats({ detail }: { detail?: SessionDetail }) {
  if (!detail) return null;
  const { model, thinkingLevel, usage, contextUsage } = detail.stats;
  return (
    <div className="stats-bar">
      <span title={model}>{model ?? 'Default model'}</span>
      {thinkingLevel && <span>{thinkingLevel}</span>}
      {contextUsage && <ContextMeter usage={contextUsage} />}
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
  desktop = false,
  initialDraft = '',
  onDraftChange,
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
  desktop?: boolean;
  initialDraft?: string;
  onDraftChange?: (draft: string) => void;
  onBack: () => void;
  onRefresh: () => Promise<void>;
  onChanged: () => Promise<void>;
  onClosed: () => void;
  onResume: (path: string) => void;
  onError: (error: unknown) => void;
}) {
  const [prompt, setPrompt] = useState(initialDraft);
  const [actionBusy, setActionBusy] = useState(false);
  const [view, setView] = useState<'transcript' | 'changes'>('transcript');
  const [showScrollToLatest, setShowScrollToLatest] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const isLive = summary.kind === 'live';
  const showSideBySide = desktop;
  const canPrompt =
    isLive &&
    (summary.status === 'idle' || summary.status === 'done' || summary.status === 'error');
  const successfulEditRevision =
    detail?.items
      .flatMap((item) =>
        item.type === 'tool' &&
        item.name.toLowerCase() === 'edit' &&
        item.status === 'completed' &&
        !item.isError
          ? [item.callId]
          : [],
      )
      .join('\n') ?? '';

  const updatePrompt = (value: string) => {
    setPrompt(value);
    onDraftChange?.(value);
  };

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || (!showSideBySide && view === 'changes')) return;
    if (stickToBottom.current) {
      element.scrollTop = element.scrollHeight;
      setShowScrollToLatest(false);
    } else {
      setShowScrollToLatest(element.scrollHeight - element.scrollTop - element.clientHeight >= 100);
    }
  }, [detail, showSideBySide, view]);

  const scrollToLatest = () => {
    const element = scrollRef.current;
    if (!element) return;
    stickToBottom.current = true;
    element.scrollTop = element.scrollHeight;
    setShowScrollToLatest(false);
    element.focus({ preventScroll: true });
  };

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
    updatePrompt('');
    await run(() => api.prompt(summary, text));
  };
  const close = async () => {
    if (!window.confirm(`Close “${summary.name}”? This terminates its Herdr Core pane.`)) return;
    const closed = await run(() => api.close(summary), false);
    if (closed) onClosed();
  };

  return (
    <main className={`session-view${desktop ? ' desktop-session-view' : ''}`}>
      <header className="session-header">
        {!desktop && (
          <button
            className="icon-button"
            type="button"
            onClick={onBack}
            aria-label="Back to sessions"
          >
            ←
          </button>
        )}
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
              className="session-control-button stop-session-button"
              type="button"
              onClick={() => void run(() => api.stop(summary))}
              disabled={actionBusy}
              aria-label="Stop current turn"
              title="Stop current turn"
            >
              <span aria-hidden="true">■</span> Stop
            </button>
            <button
              className="session-control-button close-session-button"
              type="button"
              onClick={close}
              disabled={actionBusy}
              aria-label="Close session"
              title="Close session"
            >
              <span aria-hidden="true">×</span> Close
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
      <Stats detail={detail} />
      {!desktop && (
        <div className="segmented session-view-switch" role="group" aria-label="Session content">
          <button
            type="button"
            className={view === 'transcript' ? 'active' : ''}
            aria-pressed={view === 'transcript'}
            onClick={() => setView('transcript')}
          >
            Transcript
          </button>
          <button
            type="button"
            className={view === 'changes' ? 'active' : ''}
            aria-pressed={view === 'changes'}
            onClick={() => setView('changes')}
          >
            Changes
          </button>
        </div>
      )}
      <div className={showSideBySide ? 'desktop-session-content' : 'mobile-session-content'}>
        <section
          className={showSideBySide ? 'desktop-transcript-panel' : 'mobile-transcript-panel'}
          aria-label={showSideBySide ? 'Conversation' : undefined}
          hidden={!showSideBySide && view === 'changes'}
        >
          <div className="conversation-container">
            {detail && isLive && (showSideBySide || view === 'transcript') && detail.approval ? (
              <ApprovalPanel
                detail={detail}
                session={summary}
                busy={actionBusy}
                onKeys={(keys) => void run(() => api.keys(summary, keys))}
              />
            ) : (
              <>
                <div className="conversation-main">
                  <div
                    className="conversation-scroll"
                    ref={scrollRef}
                    role="region"
                    aria-label="Session transcript"
                    tabIndex={0}
                    onScroll={(event) => {
                      const element = event.currentTarget;
                      const isAtBottom =
                        element.scrollHeight - element.scrollTop - element.clientHeight < 100;
                      stickToBottom.current = isAtBottom;
                      setShowScrollToLatest(!isAtBottom);
                    }}
                  >
                    {!detail ? (
                      <p className="empty-state">Loading transcript…</p>
                    ) : (
                      <Transcript items={detail.items} />
                    )}
                  </div>
                  {showScrollToLatest && (
                    <button
                      className="scroll-latest-button"
                      type="button"
                      onClick={scrollToLatest}
                      aria-label="Scroll to latest messages"
                    >
                      <span aria-hidden="true">↓</span> Latest
                    </button>
                  )}
                </div>
                <TaskPanel items={detail?.items ?? []} />
              </>
            )}
          </div>
          {isLive && (
            <div className="composer-wrap">
              <div className="composer">
                <textarea
                  value={prompt}
                  onChange={(event) => updatePrompt(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      if (event.nativeEvent.isComposing) return;
                      event.preventDefault();
                      if (canPrompt && !actionBusy) void send();
                    }
                  }}
                  placeholder={canPrompt ? 'Message Pi…' : 'Draft next message…'}
                  aria-label="Message Pi"
                  rows={1}
                  disabled={actionBusy}
                />
                <SubmitButton
                  status={summary.status ?? 'unknown'}
                  disabled={!prompt.trim() || !canPrompt || actionBusy}
                  onSubmit={() => void send()}
                />
              </div>
            </div>
          )}
        </section>
        {(showSideBySide || view === 'changes') && (
          <SessionDiffView
            key={summary.id}
            session={summary}
            refreshRevision={successfulEditRevision}
            onChanged={onChanged}
            onDeleted={onClosed}
          />
        )}
      </div>
    </main>
  );
}
