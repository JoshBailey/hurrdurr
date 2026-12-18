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

/** The offset (px) allowed before a candidate counts as scrolled out of view. */
const SCROLL_EDGE_TOLERANCE = 8;

/**
 * Targets park one edge tolerance below the scroller top. Next must clear another full
 * tolerance so sub-pixel scroll rounding cannot make the parked target look like the next
 * stop.
 */
const SCROLL_NEXT_TOLERANCE = SCROLL_EDGE_TOLERANCE * 2;

/** Distance (px) from the bottom that still counts as following live output. */
const SCROLL_BOTTOM_TOLERANCE = 100;

function isNearBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight < SCROLL_BOTTOM_TOLERANCE;
}

type ScrollDirection = 'previous' | 'next';

interface CandidateTargets {
  previous?: HTMLElement;
  next?: HTMLElement;
}

interface ScrollNavAvailability {
  previousUserInput: boolean;
  nextUserInput: boolean;
  previousAgentOutput: boolean;
  nextAgentOutput: boolean;
  bottom: boolean;
}

const EMPTY_SCROLL_NAV: ScrollNavAvailability = {
  previousUserInput: false,
  nextUserInput: false,
  previousAgentOutput: false,
  nextAgentOutput: false,
  bottom: false,
};

/** User inputs in document order. */
function userInputs(element: HTMLElement): HTMLElement[] {
  // Role labels are a fixed set, so a class query avoids escaping user-controlled IDs.
  return Array.from(element.querySelectorAll<HTMLElement>('.message[data-role="user"]'));
}

function assistantOutputs(element: HTMLElement): HTMLElement[] {
  // Only answer bubbles count as agent output: `.message-thinking` blocks and separate
  // tool items must never become jump targets.
  return Array.from(
    element.querySelectorAll<HTMLElement>('.message[data-role="assistant"] .assistant-content'),
  );
}

/**
 * Finds the nearest candidates on either side of the viewport top. A target parked at the
 * 8px reading tolerance is skipped by both directions, so repeated presses keep walking
 * to the previous or next candidate instead of refocusing the element already on screen.
 */
function candidateTargets(element: HTMLElement, candidates: HTMLElement[]): CandidateTargets {
  // Measuring against the scroller rather than offsetTop keeps this correct regardless of
  // which ancestor happens to be positioned.
  const top = element.getBoundingClientRect().top;
  const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight);
  let previous: HTMLElement | undefined;
  let next: HTMLElement | undefined;
  for (const candidate of candidates) {
    const offset = candidate.getBoundingClientRect().top - top;
    const desiredScroll = Math.min(
      maxScroll,
      Math.max(0, element.scrollTop + offset - SCROLL_EDGE_TOLERANCE),
    );
    if (offset < -SCROLL_EDGE_TOLERANCE && desiredScroll < element.scrollTop) previous = candidate;
    if (!next && offset > SCROLL_NEXT_TOLERANCE && desiredScroll > element.scrollTop) {
      next = candidate;
    }
  }
  return { previous, next };
}

function userInputTargets(element: HTMLElement): CandidateTargets {
  return candidateTargets(element, userInputs(element));
}

function agentOutputTargets(element: HTMLElement): CandidateTargets {
  return candidateTargets(element, assistantOutputs(element));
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
  const [scrollNav, setScrollNav] = useState<ScrollNavAvailability>(EMPTY_SCROLL_NAV);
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

  // Side-nav availability mirrors what the reader can actually reach from the current
  // scroll position in both directions, while Bottom appears only once they have left the
  // bottom tolerance.
  const syncScrollControls = (element: HTMLDivElement, nearBottom: boolean) => {
    const inputs = userInputTargets(element);
    const outputs = agentOutputTargets(element);
    setScrollNav({
      previousUserInput: inputs.previous !== undefined,
      nextUserInput: inputs.next !== undefined,
      previousAgentOutput: outputs.previous !== undefined,
      nextAgentOutput: outputs.next !== undefined,
      bottom: !nearBottom,
    });
  };

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || (!showSideBySide && view === 'changes')) return;
    if (stickToBottom.current) {
      element.scrollTop = element.scrollHeight;
      syncScrollControls(element, true);
    } else {
      syncScrollControls(element, isNearBottom(element));
    }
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

  const scrollToBottom = () => {
    const element = scrollRef.current;
    if (!element) return;
    stickToBottom.current = true;
    element.scrollTop = element.scrollHeight;
    syncScrollControls(element, true);
    element.focus({ preventScroll: true });
  };

  // Upward reading jumps deliberately do not resume following the bottom, so live output
  // cannot yank the reader away from an earlier prompt or answer.
  const scrollToTarget = (target: HTMLElement | undefined) => {
    const element = scrollRef.current;
    if (!element || !target) return;
    stickToBottom.current = false;
    const offset = target.getBoundingClientRect().top - element.getBoundingClientRect().top;
    element.scrollTop = Math.max(0, element.scrollTop + offset - SCROLL_EDGE_TOLERANCE);
    syncScrollControls(element, isNearBottom(element));
    element.focus({ preventScroll: true });
  };

  const scrollToUserInput = (direction: ScrollDirection) => {
    const element = scrollRef.current;
    if (element) scrollToTarget(userInputTargets(element)[direction]);
  };

  const scrollToAgentOutput = (direction: ScrollDirection) => {
    const element = scrollRef.current;
    if (element) scrollToTarget(agentOutputTargets(element)[direction]);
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
  const showScrollNav =
    scrollNav.previousUserInput ||
    scrollNav.nextUserInput ||
    scrollNav.previousAgentOutput ||
    scrollNav.nextAgentOutput ||
    scrollNav.bottom;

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
                      const nearBottom = isNearBottom(element);
                      stickToBottom.current = nearBottom;
                      syncScrollControls(element, nearBottom);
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
                  {showScrollNav && (
                    <div className="scroll-nav" role="group" aria-label="Conversation navigation">
                      <div
                        className="scroll-nav-group"
                        role="group"
                        aria-label="User input navigation"
                      >
                        <button
                          className="scroll-nav-button user-input"
                          type="button"
                          disabled={!scrollNav.previousUserInput}
                          onClick={() => scrollToUserInput('previous')}
                          aria-label="Scroll to previous user input"
                          title={
                            scrollNav.previousUserInput
                              ? 'Jump to the previous user input above; press again for the one before it'
                              : 'No previous user input above'
                          }
                        >
                          <span aria-hidden="true">↑</span> Input
                        </button>
                        <button
                          className="scroll-nav-button user-input"
                          type="button"
                          disabled={!scrollNav.nextUserInput}
                          onClick={() => scrollToUserInput('next')}
                          aria-label="Scroll to next user input"
                          title={
                            scrollNav.nextUserInput
                              ? 'Jump to the next user input below; press again for the one after it'
                              : 'No next user input below'
                          }
                        >
                          <span aria-hidden="true">↓</span> Input
                        </button>
                      </div>
                      <div
                        className="scroll-nav-group"
                        role="group"
                        aria-label="Agent output navigation"
                      >
                        <button
                          className="scroll-nav-button agent-output"
                          type="button"
                          disabled={!scrollNav.previousAgentOutput}
                          onClick={() => scrollToAgentOutput('previous')}
                          aria-label="Scroll to previous agent output"
                          title={
                            scrollNav.previousAgentOutput
                              ? 'Jump to the previous agent output above; press again for the one before it'
                              : 'No previous agent output above'
                          }
                        >
                          <span aria-hidden="true">↑</span> Agent
                        </button>
                        <button
                          className="scroll-nav-button agent-output"
                          type="button"
                          disabled={!scrollNav.nextAgentOutput}
                          onClick={() => scrollToAgentOutput('next')}
                          aria-label="Scroll to next agent output"
                          title={
                            scrollNav.nextAgentOutput
                              ? 'Jump to the next agent output below; press again for the one after it'
                              : 'No next agent output below'
                          }
                        >
                          <span aria-hidden="true">↓</span> Agent
                        </button>
                      </div>
                      <button
                        className="scroll-nav-button chat-bottom"
                        type="button"
                        disabled={!scrollNav.bottom}
                        onClick={scrollToBottom}
                        aria-label="Scroll to bottom of chat"
                        title="Jump to the bottom of the conversation"
                      >
                        <span aria-hidden="true">↓</span> Bottom
                      </button>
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
