import { useEffect, useRef, useState } from 'react';

import type {
  ChangeSessionModelInput,
  ContextUsage,
  ModelInfo,
  ProjectInfo,
  PromptAttachment,
  SessionCommandInfo,
  SessionDetail,
  SessionSummary,
} from '../shared/types';
import { api } from './api';
import { ChangeModelDialog } from './ChangeModelDialog';
import { ConfirmDialog } from './ConfirmDialog';
import { PromptComposer } from './PromptComposer';
import { RenameSessionDialog } from './RenameSessionDialog';
import { SessionDiffView } from './SessionDiffView';
import { repositoryName } from './session-names';
import { SubagentPanel } from './SubagentPanel';
import { TaskPanel } from './TaskPanel';
import { Transcript } from './Transcript';

const number = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

/** The offset (px) allowed before a prompt counts as scrolled out of view. */
const SCROLL_EDGE_TOLERANCE = 8;

/** Prompts in document order, which is also the backward navigation order. */
function userMessages(element: HTMLElement): HTMLElement[] {
  // Role labels are a fixed set, so a class query avoids escaping user-controlled IDs.
  return Array.from(element.querySelectorAll<HTMLElement>('.message[data-role="user"]'));
}

/**
 * Finds the prompt closest above the visible top edge, which is the next stop when the
 * reader walks backwards through the conversation. Prompts already on screen are not
 * candidates, so re-measuring after a jump targets the one before it: repeated presses
 * step back through earlier prompts instead of re-focusing the prompt now at the top.
 */
function previousUserMessage(element: HTMLElement): HTMLElement | undefined {
  // Measuring against the scroller rather than offsetTop keeps this correct regardless of
  // which ancestor happens to be positioned.
  const top = element.getBoundingClientRect().top;
  let target: HTMLElement | undefined;
  for (const message of userMessages(element)) {
    if (message.getBoundingClientRect().top - top < -SCROLL_EDGE_TOLERANCE) target = message;
  }
  return target;
}

function assistantResponses(element: HTMLElement): HTMLElement[] {
  // Only answer bubbles count as responses: `.message-thinking` blocks and separate tool
  // items must never become jump targets, even when they are taller than the viewport.
  return Array.from(
    element.querySelectorAll<HTMLElement>('.message[data-role="assistant"] .assistant-content'),
  );
}

/**
 * Finds the oversized assistant response bubble that currently contains the top of the
 * viewport. Short replies already sit close to the previous prompt, and a response that
 * has scrolled completely past the top edge is no longer the one being read.
 */
function currentLongAssistantResponse(element: HTMLElement): HTMLElement | undefined {
  const viewportHeight = element.clientHeight;
  if (viewportHeight <= 0) return undefined;
  const top = element.getBoundingClientRect().top;
  const minimumHeight = viewportHeight * 1.5;
  let target: HTMLElement | undefined;
  for (const response of assistantResponses(element)) {
    const rect = response.getBoundingClientRect();
    if (
      rect.top < top - SCROLL_EDGE_TOLERANCE &&
      rect.bottom > top &&
      rect.height >= minimumHeight
    ) {
      target = response;
    }
  }
  return target;
}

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

function Stats({
  detail,
  isLive,
  canChangeModel,
  changeModelHint,
  onChangeModel,
}: {
  detail?: SessionDetail;
  isLive: boolean;
  canChangeModel: boolean;
  changeModelHint: string;
  onChangeModel: () => void;
}) {
  if (!detail) return null;
  const { model, thinkingLevel, usage, contextUsage } = detail.stats;
  // One chip keeps the model and its effort together the way Pi reports them, and keeps
  // the stats bar compact on a phone.
  const modelLabel = `${model ?? 'Default model'}${thinkingLevel ? `:${thinkingLevel}` : ''}`;
  const usageDescription = `${usage.totalTokens.toLocaleString()} cumulative processed tokens: ${usage.input.toLocaleString()} input + ${usage.output.toLocaleString()} output + ${usage.cacheRead.toLocaleString()} cache reads + ${usage.cacheWrite.toLocaleString()} cache writes. Cached context is counted on each model call.`;
  return (
    <div className="stats-bar">
      {isLive ? (
        <button
          className="stats-button model-stat"
          type="button"
          onClick={onChangeModel}
          disabled={!canChangeModel}
          aria-label={`Change model and effort (currently ${modelLabel})`}
          title={`${modelLabel} · ${changeModelHint}`}
        >
          <span className="model-stat-label">
            <bdi>{modelLabel}</bdi>
          </span>
          <svg
            className="model-stat-icon"
            aria-hidden="true"
            viewBox="0 0 16 16"
            width="10"
            height="10"
            focusable="false"
          >
            <path
              d="M11.7 1.9a1.4 1.4 0 0 1 2 2l-.9.9-2-2 .9-.9Zm-2.3 2.3 2 2-6.5 6.5-2.7.7.7-2.7 6.5-6.5Z"
              fill="currentColor"
            />
          </svg>
        </button>
      ) : (
        <span className="model-stat-line" title={modelLabel}>
          <bdi>{modelLabel}</bdi>
        </span>
      )}
      {contextUsage && <ContextMeter usage={contextUsage} />}
      <span title={usageDescription}>
        {number.format(usage.input)}/{number.format(usage.output)} tok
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
  projects = [],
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
  projects?: ProjectInfo[];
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
  const [showCloseDialog, setShowCloseDialog] = useState(false);
  const [showRenameDialog, setShowRenameDialog] = useState(false);
  const [showModelDialog, setShowModelDialog] = useState(false);
  const [modelOptions, setModelOptions] = useState<ModelInfo[]>([]);
  const [commands, setCommands] = useState<SessionCommandInfo[]>([]);
  const [pendingCommand, setPendingCommand] = useState<{
    command: SessionCommandInfo;
    argument: string;
  }>();
  const [view, setView] = useState<'transcript' | 'changes'>('transcript');
  const [showScrollToLatest, setShowScrollToLatest] = useState(false);
  const [showScrollToPreviousInput, setShowScrollToPreviousInput] = useState(false);
  const [showScrollToResponseStart, setShowScrollToResponseStart] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const isLive = summary.kind === 'live';
  const asyncActive = isLive ? (summary.asyncRuns?.active ?? 0) : 0;
  const asyncWorkingLabel =
    asyncActive === 1
      ? '1 subagent run still working'
      : `${asyncActive} subagent runs still working`;
  const showSideBySide = desktop;
  const canPrompt =
    isLive &&
    (summary.status === 'idle' || summary.status === 'done' || summary.status === 'error');
  const canChangeModel = isLive && canPrompt && !actionBusy;
  const changeModelHint = !isLive
    ? 'Only live sessions can change their model.'
    : summary.status === 'blocked'
      ? 'Resolve the pending dialog before changing the model.'
      : canPrompt
        ? 'Change model and effort'
        : `Pi is ${summary.status ?? 'busy'}; wait for it to finish before changing its model.`;
  // A completed `edit` or `write` is the clearest signal that the working tree moved, so the
  // Changes pane reloads then. Anything else (a bash command creating files, for example)
  // shows up on the next explicit refresh or when the pane is reopened.
  const successfulEditRevision =
    detail?.items
      .flatMap((item) =>
        item.type === 'tool' &&
        (item.name.toLowerCase() === 'edit' || item.name.toLowerCase() === 'write') &&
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
      setShowScrollToPreviousInput(false);
    } else {
      setShowScrollToLatest(element.scrollHeight - element.scrollTop - element.clientHeight >= 100);
      setShowScrollToPreviousInput(previousUserMessage(element) !== undefined);
    }
    setShowScrollToResponseStart(currentLongAssistantResponse(element) !== undefined);
  }, [detail, showSideBySide, view]);

  useEffect(() => {
    if (!isLive) {
      setCommands([]);
      return;
    }
    let cancelled = false;
    void api
      .commands(summary)
      .then((result) => {
        if (!cancelled) setCommands(result.commands);
      })
      // Command discovery only drives the palette; unknown commands still stay local and
      // are rejected before any text reaches Pi.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // The session summary object is replaced by background refreshes; only identity or
    // working directory changes should refetch the resource catalog.
  }, [isLive, summary.id, summary.paneId, summary.path, summary.cwd]);

  useEffect(() => {
    if (!showModelDialog) return;
    let cancelled = false;
    void api
      .models()
      .then((result) => {
        if (!cancelled) setModelOptions(result.models);
      })
      // The picker still accepts typed IDs when the catalog is unavailable; the server
      // rejects any ID it cannot verify, so an empty list is a hint, not a blocker.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [showModelDialog]);

  const scrollToLatest = () => {
    const element = scrollRef.current;
    if (!element) return;
    stickToBottom.current = true;
    element.scrollTop = element.scrollHeight;
    setShowScrollToLatest(false);
    setShowScrollToPreviousInput(false);
    setShowScrollToResponseStart(currentLongAssistantResponse(element) !== undefined);
    element.focus({ preventScroll: true });
  };

  // Deliberately does not resume following the bottom: the reader asked to re-read an
  // earlier prompt, so new output must not yank them away from it.
  const scrollToPreviousInput = () => {
    const element = scrollRef.current;
    if (!element) return;
    const message = previousUserMessage(element);
    if (!message) return;
    stickToBottom.current = false;
    const offset = message.getBoundingClientRect().top - element.getBoundingClientRect().top;
    element.scrollTop = Math.max(0, element.scrollTop + offset - SCROLL_EDGE_TOLERANCE);
    setShowScrollToLatest(true);
    // The prompt that just moved to the top edge is now on screen, so the button stays
    // only while another prompt is still above it.
    setShowScrollToPreviousInput(previousUserMessage(element) !== undefined);
    setShowScrollToResponseStart(currentLongAssistantResponse(element) !== undefined);
    element.focus({ preventScroll: true });
  };

  // Like the previous-input jump, this is a reading aid: it never resumes bottom-following.
  const scrollToResponseStart = () => {
    const element = scrollRef.current;
    if (!element) return;
    const response = currentLongAssistantResponse(element);
    if (!response) return;
    stickToBottom.current = false;
    const offset = response.getBoundingClientRect().top - element.getBoundingClientRect().top;
    element.scrollTop = Math.max(0, element.scrollTop + offset - SCROLL_EDGE_TOLERANCE);
    setShowScrollToLatest(element.scrollHeight - element.scrollTop - element.clientHeight >= 100);
    setShowScrollToPreviousInput(previousUserMessage(element) !== undefined);
    setShowScrollToResponseStart(currentLongAssistantResponse(element) !== undefined);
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
  const send = async (text: string, attachments: PromptAttachment[]): Promise<boolean> => {
    if ((!text && attachments.length === 0) || !canPrompt || actionBusy) return false;
    return run(() => api.prompt(summary, text, attachments));
  };
  const refreshCommands = () => {
    if (!isLive) return;
    void api
      .commands(summary)
      .then((result) => setCommands(result.commands))
      .catch(() => undefined);
  };
  const runCommand = async (command: SessionCommandInfo, argument: string): Promise<boolean> => {
    if (!canPrompt || actionBusy) return false;
    if (command.policy === 'confirm') {
      setPendingCommand({ command, argument });
      return false;
    }
    const ran = await run(() => api.runCommand(summary, { name: command.name, argument }));
    if (ran && command.name === 'reload') refreshCommands();
    return ran;
  };
  const confirmCommand = async () => {
    if (!pendingCommand) return;
    const { command, argument } = pendingCommand;
    const ran = await run(() =>
      api.runCommand(summary, { name: command.name, argument, confirm: true }),
    );
    if (ran) {
      setPendingCommand(undefined);
      updatePrompt('');
      if (command.name === 'reload') refreshCommands();
    }
  };
  const close = async () => {
    const closed = await run(() => api.close(summary), false);
    if (closed) {
      setShowCloseDialog(false);
      onClosed();
    }
  };
  const rename = async (name: string) => {
    const renamed = await run(() => api.rename(summary, name));
    if (renamed) setShowRenameDialog(false);
  };
  const changeModel = async (input: ChangeSessionModelInput) => {
    const applied = await run(() => api.changeModel(summary, input));
    if (applied) setShowModelDialog(false);
  };
  const canRename = isLive && summary.status !== 'blocked' && summary.status !== 'unknown';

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
          <span>{repositoryName(summary, projects)}</span>
        </button>
        {isLive && (
          <button
            className="session-control-button rename-session-button"
            type="button"
            onClick={() => setShowRenameDialog(true)}
            disabled={actionBusy || !canRename}
            aria-label="Rename session"
            title={canRename ? 'Rename session' : 'Resolve the pending dialog before renaming'}
          >
            <svg aria-hidden="true" viewBox="0 0 16 16" width="15" height="15" focusable="false">
              <path
                d="M11.7 1.9a1.4 1.4 0 0 1 2 2l-.9.9-2-2 .9-.9Zm-2.3 2.3 2 2-6.5 6.5-2.7.7.7-2.7 6.5-6.5Z"
                fill="currentColor"
              />
            </svg>
          </button>
        )}
        {isLive ? (
          <button
            className="session-control-button close-session-button"
            type="button"
            onClick={() => setShowCloseDialog(true)}
            disabled={actionBusy}
            aria-label="End session"
            title="End session"
          >
            <span aria-hidden="true">×</span> End Session
          </button>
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
      <Stats
        detail={detail}
        isLive={isLive}
        canChangeModel={canChangeModel}
        changeModelHint={changeModelHint}
        onChangeModel={() => setShowModelDialog(true)}
      />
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
                      // A long answer can push the prompt that caused it off the top while the
                      // reader is still following the bottom. Jumping back is a response to
                      // scrolling up, so it stays hidden until they actually leave the bottom.
                      setShowScrollToPreviousInput(
                        !isAtBottom && previousUserMessage(element) !== undefined,
                      );
                      setShowScrollToResponseStart(
                        currentLongAssistantResponse(element) !== undefined,
                      );
                    }}
                  >
                    {!detail ? (
                      <p className="empty-state">Loading transcript…</p>
                    ) : (
                      <>
                        <Transcript items={detail.items} cwd={detail.summary.cwd || undefined} />
                        {summary.status === 'working' && (
                          <div
                            className="working-indicator"
                            role="status"
                            aria-label="Pi is working"
                          >
                            <span className="working-label">Working…</span>
                            <div className="working-logo">
                              <img src="/icons/icon-192.png" alt="" />
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                  {showScrollToResponseStart && (
                    <button
                      className="scroll-jump-button response-start"
                      type="button"
                      onClick={scrollToResponseStart}
                      aria-label="Scroll to start of response"
                      title="Jump to the start of this response"
                    >
                      <span aria-hidden="true">↑</span> Start
                    </button>
                  )}
                  {(showScrollToPreviousInput || showScrollToLatest) && (
                    <div className="scroll-jump-bar">
                      {showScrollToPreviousInput && (
                        <button
                          className="scroll-jump-button previous-prompt"
                          type="button"
                          onClick={scrollToPreviousInput}
                          aria-label="Scroll to previous user message"
                          title="Jump to the earlier prompt above this point"
                        >
                          <span aria-hidden="true">↑</span> Previous input
                        </button>
                      )}
                      {showScrollToLatest && (
                        <button
                          className="scroll-jump-button latest-prompt"
                          type="button"
                          onClick={scrollToLatest}
                          aria-label="Scroll to latest messages"
                        >
                          <span aria-hidden="true">↓</span> Latest
                        </button>
                      )}
                    </div>
                  )}
                </div>
                <SubagentPanel
                  items={detail?.items ?? []}
                  cwd={detail?.summary.cwd || undefined}
                  activity={detail?.subagentActivity}
                />
                <TaskPanel items={detail?.items ?? []} />
              </>
            )}
            {asyncActive > 0 && summary.status !== 'working' && (
              <div className="async-work-status" role="status" aria-label={asyncWorkingLabel}>
                <span className="status-dot" aria-hidden="true" />
                <span>{asyncWorkingLabel}</span>
              </div>
            )}
          </div>
          {isLive && (
            <PromptComposer
              status={summary.status ?? 'unknown'}
              draft={prompt}
              canPrompt={canPrompt}
              busy={actionBusy}
              commands={commands}
              onDraftChange={updatePrompt}
              onSubmit={send}
              onRunCommand={runCommand}
              onStop={() => run(() => api.stop(summary))}
            />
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
      {showRenameDialog && (
        <RenameSessionDialog
          currentName={summary.name}
          busy={actionBusy}
          onCancel={() => setShowRenameDialog(false)}
          onRename={(name) => void rename(name)}
        />
      )}
      {showModelDialog && (
        <ChangeModelDialog
          models={modelOptions}
          currentModel={detail?.stats.model}
          currentThinkingLevel={detail?.stats.thinkingLevel}
          busy={actionBusy}
          onCancel={() => setShowModelDialog(false)}
          onApply={(input) => void changeModel(input)}
        />
      )}
      {showCloseDialog && (
        <ConfirmDialog
          title="End session?"
          description={`This terminates “${summary.name}” and its Herdr Core pane.`}
          confirmLabel="End session"
          busyConfirmLabel="Ending…"
          busy={actionBusy}
          onCancel={() => setShowCloseDialog(false)}
          onConfirm={() => void close()}
        />
      )}
      {pendingCommand && (
        <ConfirmDialog
          title={`Run /${pendingCommand.command.name}?`}
          description={pendingCommand.command.confirmation ?? pendingCommand.command.description}
          confirmLabel={`Run /${pendingCommand.command.name}`}
          busyConfirmLabel="Running…"
          busy={actionBusy}
          onCancel={() => setPendingCommand(undefined)}
          onConfirm={() => void confirmCommand()}
        />
      )}
    </main>
  );
}
