import { randomBytes, randomUUID } from 'node:crypto';
import { readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

import {
  MAX_SESSION_CLEANUP,
  THINKING_LEVELS,
  type BootstrapData,
  type ChangeSessionModelInput,
  type CreateSessionInput,
  type ModelInfo,
  type ProjectInfo,
  type PromptAttachment,
  type RunSessionCommandInput,
  type SessionCleanupResult,
  type SessionCleanupSkip,
  type SessionCommandInfo,
  type SessionDetail,
  type SessionSummary,
  type SubagentActivity,
  type ThinkingLevel,
} from '../shared/types';
import { assertCondition, ServiceError } from './errors';
import { readSessionDiff } from './git-diff';
import { HerdrClient, type HerdrAgent, isPiAgent, piSessionId, piSessionPath } from './herdr';
import { PiCommandCatalog } from './pi-commands';
import { PiSessionStore } from './pi-sessions';
import { formatPromptWithAttachments, PromptAttachmentStore } from './prompt-attachments';
import { SessionWorkspaceStore, workspaceInfo } from './session-workspaces';
import {
  SubagentRunStore,
  transcriptArtifactRunIds,
  transcriptCountedRunIds,
  transcriptRunIds,
  uncountedAsyncCost,
} from './subagent-run-state';

const ALLOWED_KEYS = new Set([
  '1',
  '2',
  '3',
  '4',
  'y',
  'n',
  'enter',
  'esc',
  'ctrl+c',
  'up',
  'down',
  'left',
  'right',
  'tab',
  'space',
]);

interface ParsedSessionCommand {
  name: string;
  argument: string;
}

function assertPlainPromptText(text: string): void {
  const leading = text.trimStart();
  // A slash or bang typed into the regular prompt box would be interpreted by Pi's
  // interactive editor as a command or shell execution. Commands must use the
  // structured endpoint so policy, arguments, and confirmation are enforced.
  assertCondition(
    !leading.startsWith('/'),
    400,
    'command_requires_command_route',
    'Choose a command from the palette to run Pi slash commands.',
  );
  assertCondition(
    !leading.startsWith('!'),
    400,
    'shell_command_not_allowed',
    'Shell commands cannot be sent from Hurrdurr. Run them in the Pi terminal instead.',
  );
}

function normalizeCommandInput(input: RunSessionCommandInput): ParsedSessionCommand {
  const name = input.name.trim();
  const argument = (input.argument ?? '').trim();
  assertCondition(
    /^[A-Za-z0-9][A-Za-z0-9:_-]{0,119}$/.test(name),
    400,
    'invalid_command',
    'Invalid Pi command name.',
  );
  assertCondition(
    !/[\u0000-\u001f\u007f]/.test(argument),
    400,
    'invalid_command_argument',
    'Command arguments cannot contain control characters.',
  );
  return { name, argument };
}

function normalizeSessionName(name: string): string {
  const clean = name.trim();
  assertCondition(
    clean.length > 0 && clean.length <= 100 && !/[\u0000-\u001f\u007f]/.test(clean),
    400,
    'invalid_session_name',
    'Session names must be 1–100 characters without control characters.',
  );
  return clean;
}

function validateThinkingLevel(argument: string): ThinkingLevel {
  assertCondition(
    (THINKING_LEVELS as readonly string[]).includes(argument),
    400,
    'invalid_thinking_level',
    `Thinking level must be one of: ${THINKING_LEVELS.join(', ')}.`,
  );
  return argument as ThinkingLevel;
}

/** The selectable Pi models on this machine; `PiModelCatalog` is the real implementation. */
export interface ModelCatalog {
  list(): Promise<ModelInfo[]>;
}

export class SessionService {
  constructor(
    readonly projectsRoot: string,
    private readonly herdr: HerdrClient,
    private readonly store: PiSessionStore,
    private readonly workspaces: SessionWorkspaceStore,
    private readonly models: ModelCatalog,
    private readonly attachments = new PromptAttachmentStore(),
    private readonly commandCatalog = new PiCommandCatalog(join(homedir(), '.pi', 'agent')),
    private readonly subagentRuns = new SubagentRunStore(),
  ) {}

  async projects(): Promise<ProjectInfo[]> {
    const entries = await readdir(this.projectsRoot, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => ({ name: entry.name, path: resolve(this.projectsRoot, entry.name) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async liveSessions(): Promise<SessionSummary[]> {
    const [snapshot, history, activeCounts] = await Promise.all([
      this.herdr.snapshot(),
      this.store.listHistory(),
      this.subagentRuns.activeCounts(),
    ]);
    const historyByPath = new Map(history.map((item) => [item.path, item]));
    const pathCounts = new Map<string, number>();
    for (const agent of snapshot.agents.filter(isPiAgent)) {
      const path = piSessionPath(agent);
      if (path) pathCounts.set(path, (pathCounts.get(path) ?? 0) + 1);
    }
    const workspaces = new Map(
      snapshot.workspaces.map((workspace) => [workspace.workspace_id, workspace.label]),
    );
    const now = new Date().toISOString();

    return snapshot.agents
      .filter(isPiAgent)
      .map((agent): SessionSummary => {
        const path = piSessionPath(agent);
        const historical = path ? historyByPath.get(path) : undefined;
        const mapping = !path ? 'unmapped' : pathCounts.get(path) === 1 ? 'mapped' : 'ambiguous';
        const cwd = agent.foreground_cwd || agent.cwd || historical?.cwd || '';
        const sessionId = historical?.sessionId ?? piSessionId(agent);
        const asyncActive = activeCountsFor(activeCounts, path, sessionId);
        return {
          id: `live:${agent.pane_id}`,
          kind: 'live',
          ...(sessionId ? { sessionId } : {}),
          ...(path ? { path } : {}),
          paneId: agent.pane_id,
          workspaceLabel: workspaces.get(agent.workspace_id),
          // An explicit Hurrdurr rename is authoritative until the terminal ends;
          // otherwise Pi's persisted session name remains the source of truth.
          name:
            agent.renameName ||
            historical?.name ||
            agent.name ||
            agent.title ||
            workspaces.get(agent.workspace_id) ||
            basename(cwd) ||
            agent.pane_id,
          cwd,
          preview: historical?.preview || 'No persisted messages yet.',
          messageCount: historical?.messageCount ?? 0,
          modified: historical?.modified ?? now,
          status: agent.agent_status,
          mapping,
          ...(asyncActive ? { asyncRuns: { active: asyncActive } } : {}),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async liveRevision(): Promise<string> {
    const [snapshot, activeRunIds] = await Promise.all([
      this.herdr.snapshot(),
      this.subagentRuns.activeRunIds(),
    ]);
    // One `.active-runs` readdir plus one stat per active run; rewriting a run's
    // status.json moves this fingerprint so the SSE poll reports a session change.
    const asyncFingerprint = await this.subagentRuns.fingerprint(activeRunIds);
    return JSON.stringify(
      snapshot.agents
        .filter(isPiAgent)
        .map((agent) => [
          agent.pane_id,
          agent.agent_status,
          agent.revision,
          piSessionPath(agent),
          asyncFingerprint,
        ]),
    );
  }

  private async withWorkspaceInfo(session: SessionSummary): Promise<SessionSummary> {
    if (!session.sessionId) return session;
    const workspace = await this.workspaces.get(session.sessionId);
    if (!workspace) return session;
    return {
      ...session,
      // Managed worktree directories are opaque IDs; metadata preserves the real repository name.
      repositoryName: basename(workspace.repositoryRoot),
      // The History pane offers workspace archival directly, so it needs to know both whether
      // the session has a managed workspace and whether it was already archived.
      workspace: { archived: workspace.archivedAt !== undefined },
    };
  }

  async bootstrap(): Promise<BootstrapData> {
    // Stamp before reading: concurrent bootstraps can finish out of order, and clients use
    // this to keep an older read from overwriting a newer one. Stamping at completion
    // would rank a slow, stale read above a fast, fresh one.
    const serverTime = new Date().toISOString();
    const [projects, live, historical] = await Promise.all([
      this.projects(),
      this.liveSessions(),
      this.store.listHistory(),
    ]);
    const livePaths = new Set(
      live.map((session) => session.path).filter((path): path is string => Boolean(path)),
    );
    const liveSessionIds = new Set(
      live
        .map((session) => session.sessionId)
        .filter((sessionId): sessionId is string => Boolean(sessionId)),
    );
    const nonLiveHistory = historical.filter(
      (session) =>
        !(session.path && livePaths.has(session.path)) &&
        !(session.sessionId && liveSessionIds.has(session.sessionId)),
    );
    const [liveSessions, historicalSessions] = await Promise.all([
      Promise.all(live.map((session) => this.withWorkspaceInfo(session))),
      Promise.all(nonLiveHistory.map((session) => this.withWorkspaceInfo(session))),
    ]);
    return {
      projectsRoot: this.projectsRoot,
      projects,
      liveSessions,
      historicalSessions,
      serverTime,
    };
  }

  /**
   * Mutations that inspect live Core state and then act on it are chained per canonical
   * session path. Without this, two concurrent resumes both observe "not live" and start
   * two panes for one session file, and archive can race resume. The second caller runs
   * after the first and therefore re-observes the state it left behind.
   */
  private readonly sessionMutations = new Map<string, Promise<unknown>>();

  private serializeSessionMutation<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.sessionMutations.get(key) ?? Promise.resolve();
    const result = previous.then(task);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    this.sessionMutations.set(key, settled);
    void settled.then(() => {
      if (this.sessionMutations.get(key) === settled) this.sessionMutations.delete(key);
    });
    return result;
  }

  private async resolveTarget(paneId: string, expectedPath?: string): Promise<HerdrAgent> {
    const snapshot = await this.herdr.snapshot();
    const agents = snapshot.agents.filter(isPiAgent);
    let agent = agents.find((candidate) => candidate.pane_id === paneId);
    if (expectedPath) {
      const matching = agents.filter((candidate) => piSessionPath(candidate) === expectedPath);
      assertCondition(
        matching.length <= 1,
        409,
        'ambiguous_session',
        'More than one Herdr pane reports this Pi session.',
      );
      if (matching.length === 1) agent = matching[0];
    }
    assertCondition(agent, 404, 'agent_not_found', 'The Herdr Pi session no longer exists.');
    if (expectedPath) {
      assertCondition(
        piSessionPath(agent) === expectedPath,
        409,
        'session_changed',
        'The pane now hosts a different Pi session. Refresh and try again.',
      );
    }
    return agent;
  }

  async liveDetail(paneId: string, expectedPath?: string): Promise<SessionDetail> {
    const agent = await this.resolveTarget(paneId, expectedPath);
    const summaries = await this.liveSessions();
    const summary = summaries.find((item) => item.paneId === agent.pane_id);
    assertCondition(summary, 404, 'agent_not_found', 'The Herdr Pi session no longer exists.');
    const path = piSessionPath(agent);
    // `isSessionFile` canonicalizes before comparing against Pi's session root, so a
    // symlink inside that root cannot hand this route a file outside it.
    const detail: SessionDetail =
      path && (await this.store.isSessionFile(path))
        ? await this.store.read(path, summary)
        : { summary, items: [], stats: emptyStats() };

    if (agent.agent_status === 'blocked' || !path) {
      const terminal = await this.herdr.readTerminal(agent.pane_id);
      detail.approval = {
        text: terminal.text,
        truncated: terminal.truncated,
        revision: terminal.revision,
      };
    }
    return this.attachSubagentActivity(detail, path);
  }

  async historyDetail(path: string): Promise<SessionDetail> {
    const canonical = await this.store.validatePath(path);
    return this.attachSubagentActivity(await this.store.read(canonical), canonical);
  }

  /**
   * Attach detached run state for run ids the transcript references. History uses the same
   * reader, so a launch whose artifacts are gone reports `observed: 'unavailable'` instead
   * of leaving the UI on a running state that nothing will ever clear.
   *
   * Also folds async run cost into the session stats: parent-branch usage counts a run
   * only when pi-subagents reported its usage on a parent tool result (foreground results
   * and `bg_wait` completions), so runs that merely launched, completed via
   * `subagent-notify`, or are still running contribute their status-recorded `totalCost`
   * here instead. Cache-token components are not part of a CostSummary, so only input,
   * output, and cost advance; `totalTokens` follows the same component sum as
   * `projectTranscript`.
   */
  private async attachSubagentActivity(
    detail: SessionDetail,
    sessionPath?: string,
  ): Promise<SessionDetail> {
    const runIds = transcriptRunIds(detail.items);
    if (runIds.length === 0) return detail;
    const activity = await this.subagentRuns.activity(runIds);
    const artifactIds = transcriptArtifactRunIds(detail.items);
    for (const run of activity.runs) {
      artifactIds.push(run.runId);
      for (const step of run.steps) {
        if (step.runId) artifactIds.push(step.runId);
        for (const child of step.children ?? []) {
          if (child.runId) artifactIds.push(child.runId);
        }
      }
    }
    const runCosts = await this.subagentRuns.runCosts(artifactIds);
    const extra = uncountedAsyncCost(runCosts, new Set(transcriptCountedRunIds(detail.items)));
    const stats =
      extra.inputTokens > 0 || extra.outputTokens > 0 || extra.costUsd > 0
        ? {
            ...detail.stats,
            usage: {
              ...detail.stats.usage,
              input: detail.stats.usage.input + extra.inputTokens,
              output: detail.stats.usage.output + extra.outputTokens,
              totalTokens: detail.stats.usage.totalTokens + extra.inputTokens + extra.outputTokens,
              cost: detail.stats.usage.cost + extra.costUsd,
            },
          }
        : detail.stats;
    if (activity.runs.length === 0) {
      return stats === detail.stats ? detail : { ...detail, stats };
    }
    const [artifacts, structuredOutputs, prompts] = await Promise.all([
      this.subagentRuns.artifacts(artifactIds, sessionPath),
      this.subagentRuns.structuredOutputs(artifactIds),
      this.subagentRuns.prompts(artifactIds, sessionPath),
    ]);
    const subagentActivity: SubagentActivity = {
      ...activity,
      ...(Object.keys(artifacts).length ? { artifacts } : {}),
      ...(Object.keys(structuredOutputs).length ? { structuredOutputs } : {}),
      ...(Object.keys(prompts).length ? { prompts } : {}),
    };
    return { ...detail, stats, subagentActivity };
  }

  async liveDiff(paneId: string, expectedPath?: string) {
    const agent = await this.resolveTarget(paneId, expectedPath);
    const summaries = await this.liveSessions();
    const summary = summaries.find((item) => item.paneId === agent.pane_id);
    assertCondition(summary, 404, 'agent_not_found', 'The Herdr Pi session no longer exists.');
    assertCondition(
      summary.sessionId,
      409,
      'session_diff_unavailable',
      'This session has no stable Pi session identity for a managed workspace.',
    );
    const workspace = await this.workspaces.get(summary.sessionId);
    assertCondition(
      workspace && !workspace.archivedAt,
      409,
      'session_diff_unavailable',
      'Session changes are available only for sessions running in Hurrdurr-managed worktrees.',
    );
    const expectedCwd = await realpath(this.workspaces.cwd(workspace)).catch(() => undefined);
    const actualCwd = agent.cwd ? await realpath(agent.cwd).catch(() => undefined) : undefined;
    assertCondition(
      expectedCwd && actualCwd === expectedCwd,
      409,
      'session_diff_unavailable',
      'This session is not running in its Hurrdurr-managed worktree.',
    );
    const diff = await readSessionDiff(this.workspaces.cwd(workspace), workspace.baseTree);
    return { ...diff, workspace: workspaceInfo(workspace) };
  }

  async historyDiff(path: string) {
    const canonical = await this.store.validatePath(path);
    const summary = await this.store.summary(canonical);
    assertCondition(
      summary.sessionId,
      409,
      'session_diff_unavailable',
      'This legacy session has no managed workspace.',
    );
    const workspace = await this.workspaces.get(summary.sessionId);
    assertCondition(
      workspace,
      409,
      'session_diff_unavailable',
      'Session changes cannot be reconstructed for a legacy session without a managed workspace.',
    );
    const diff = await readSessionDiff(
      workspace.archivedAt ? workspace.repositoryRoot : this.workspaces.cwd(workspace),
      workspace.baseTree,
      workspace.archivedAt ? workspace.branch : undefined,
    );
    return { ...diff, workspace: workspaceInfo(workspace) };
  }

  private async assertInactive(
    path: string,
    sessionId: string,
    code: string,
    message: string,
  ): Promise<void> {
    const snapshot = await this.herdr.snapshot();
    const live = snapshot.agents.some(
      (agent) => piSessionPath(agent) === path || piSessionId(agent) === sessionId,
    );
    assertCondition(!live, 409, code, message);
  }

  async archiveWorkspace(path: string, discardIgnored = false) {
    const canonical = await this.store.validatePath(path);
    return this.serializeSessionMutation(canonical, async () => {
      const summary = await this.store.summary(canonical);
      assertCondition(
        summary.sessionId,
        409,
        'session_diff_unavailable',
        'No managed workspace exists.',
      );
      await this.assertInactive(
        canonical,
        summary.sessionId,
        'workspace_active',
        'Close the live session before changing its workspace.',
      );
      const workspace = await this.workspaces.archive(summary.sessionId, { discardIgnored });
      return { workspace: workspaceInfo(workspace) };
    });
  }

  /**
   * Permanently deletes a historical session: its managed workspace when it has one, and then
   * the Pi conversation itself. The workspace goes first because it can refuse dirty or unmerged
   * work; that refusal must not leave the conversation deleted and the worktree orphaned. Once
   * the workspace is gone, the JSONL can be unlinked and the session stops existing anywhere.
   */
  async deleteSession(path: string, discard: boolean): Promise<void> {
    const canonical = await this.store.validatePath(path);
    await this.serializeSessionMutation(canonical, async () => {
      const summary = await this.store.summary(canonical);
      const sessionId = summary.sessionId ?? basename(canonical, '.jsonl');
      await this.assertInactive(
        canonical,
        sessionId,
        'session_active',
        'Close the live session before deleting it.',
      );
      const workspace = await this.workspaces.get(sessionId);
      if (workspace) await this.workspaces.remove(sessionId, discard);
      await this.store.remove(canonical);
    });
  }

  /**
   * Permanently deletes a user-selected batch of historical sessions through the same
   * guards as a single delete. Every path is validated before the first mutation so an
   * invalid or escaping entry rejects the whole request without removing anything;
   * missing files and per-session refusals (live, dirty, unmerged) are reported as skipped
   * so one blocked session does not stop the rest of the batch.
   */
  async cleanupSessions(paths: string[], discard = false): Promise<SessionCleanupResult> {
    assertCondition(
      paths.length > 0 && paths.length <= MAX_SESSION_CLEANUP,
      400,
      'invalid_request',
      `Select between 1 and ${MAX_SESSION_CLEANUP} sessions to clean up.`,
    );
    type CleanupEntry = { path: string; canonical?: string; skip?: SessionCleanupSkip };
    const entries: CleanupEntry[] = [];
    const seen = new Set<string>();
    for (const path of paths) {
      let canonical: string;
      try {
        canonical = await this.store.validatePath(path);
      } catch (error) {
        if (error instanceof ServiceError && error.code === 'session_not_found') {
          entries.push({
            path,
            skip: { path, code: error.code, message: error.message },
          });
          continue;
        }
        throw error;
      }
      // Symlinked equivalents canonicalize to one file and must be deleted only once.
      if (seen.has(canonical)) continue;
      seen.add(canonical);
      entries.push({ path, canonical });
    }
    const result: SessionCleanupResult = { deleted: [], skipped: [] };
    for (const entry of entries) {
      if (entry.skip) {
        result.skipped.push(entry.skip);
        continue;
      }
      try {
        await this.deleteSession(entry.canonical!, discard);
        result.deleted.push(entry.path);
      } catch (error) {
        if (error instanceof ServiceError) {
          result.skipped.push({ path: entry.path, code: error.code, message: error.message });
          continue;
        }
        throw error;
      }
    }
    return result;
  }

  private async validateProject(cwd: string): Promise<string> {
    const canonical = await realpath(cwd).catch(() => {
      throw new ServiceError(404, 'project_not_found', 'Project directory not found.');
    });
    const root = await realpath(this.projectsRoot);
    assertCondition(
      dirname(canonical) === root,
      400,
      'invalid_project',
      `New sessions are limited to immediate child directories of ${root}.`,
    );
    const info = await stat(canonical);
    assertCondition(info.isDirectory(), 400, 'invalid_project', 'Project is not a directory.');
    return canonical;
  }

  private async cleanupNewSession(sessionId: string, paneId?: string): Promise<void> {
    let failure: unknown;
    // Close and rollback are attempted independently: a pane that is already gone makes
    // close() fail, and that must not strand the workspace behind it.
    if (paneId) {
      try {
        // Only the just-started pane is ours to close; never re-resolve by path here
        // because a failed command may have left the pane reporting stale state.
        await this.herdr.close(paneId);
      } catch (error) {
        failure = error;
      }
    }
    try {
      await this.workspaces.rollback(sessionId);
    } catch (error) {
      failure ??= error;
    }
    if (failure !== undefined) {
      throw new ServiceError(
        500,
        'workspace_cleanup_failed',
        `Session startup failed and its workspace was retained: ${failure instanceof Error ? failure.message : 'cleanup failed'}`,
      );
    }
  }

  async create(input: CreateSessionInput): Promise<{ paneId: string; delivery?: Promise<void> }> {
    assertCondition(
      !(input.initialPrompt !== undefined && input.initialCommand !== undefined),
      400,
      'invalid_request',
      'Provide either initialPrompt or initialCommand, not both.',
    );
    if (input.initialPrompt !== undefined) assertPlainPromptText(input.initialPrompt);
    const projectPath = await this.validateProject(input.cwd);
    // Validate the structured command against the selected project before allocating a
    // worktree or pane, so policy and argument failures create nothing. Execution still
    // re-checks the live pane after startup.
    if (input.initialCommand) {
      await this.validateCommand(
        projectPath,
        normalizeCommandInput(input.initialCommand),
        input.initialCommand.confirm,
      );
    }
    const sessionId = randomUUID();
    const workspace = await this.workspaces.create(sessionId, projectPath);
    const cwd = this.workspaces.cwd(workspace);
    const agentName = `mobile-${randomBytes(4).toString('hex')}`;
    const piArgs = [
      ...(input.name?.trim() ? ['--name', input.name.trim()] : []),
      ...(input.model?.trim() ? ['--model', input.model.trim()] : []),
    ];
    let started: { paneId: string };
    try {
      started = await this.herdr.startSession({
        cwd,
        label: input.name?.trim() || basename(projectPath),
        agentName,
        sessionId,
        piArgs: piArgs.length > 0 ? piArgs : undefined,
      });
    } catch (error) {
      await this.cleanupNewSession(sessionId);
      throw error;
    }
    const initialPrompt = input.initialPrompt?.trim();
    let delivery: Promise<void> | undefined;
    try {
      if (input.initialCommand) {
        ({ delivery } = await this.runCommand(started.paneId, input.initialCommand));
      } else if (initialPrompt) {
        await this.prompt(started.paneId, initialPrompt);
      }
    } catch (error) {
      await this.cleanupNewSession(sessionId, started.paneId);
      throw error;
    }
    if (delivery) {
      // Background delivery failures happen after the caller owns the session, so they are
      // reported (the route logs them) and the session stays open for retry, matching the
      // live command route. Only awaited post-start work rolls back.
      return { paneId: started.paneId, delivery };
    }
    return { paneId: started.paneId };
  }

  async resume(path: string): Promise<{ paneId: string }> {
    const canonical = await this.store.validatePath(path);
    return this.serializeSessionMutation(canonical, async () => {
      const summary = await this.store.summary(canonical);
      assertCondition(summary.cwd, 400, 'missing_cwd', 'This session has no working directory.');
      assertCondition(summary.sessionId, 400, 'missing_session_id', 'This session has no Pi ID.');
      const snapshot = await this.herdr.snapshot();
      assertCondition(
        !snapshot.agents.some(
          (agent) => piSessionPath(agent) === canonical || piSessionId(agent) === summary.sessionId,
        ),
        409,
        'already_live',
        'This session is already open in Herdr Core.',
      );
      const workspace = await this.workspaces.activate(summary.sessionId, summary.cwd);
      const cwd = this.workspaces.cwd(workspace);
      const cwdInfo = await stat(cwd).catch(() => undefined);
      assertCondition(
        cwdInfo?.isDirectory(),
        409,
        'missing_cwd',
        `Working directory does not exist: ${cwd}`,
      );
      const started = await this.herdr.startSession({
        cwd,
        label: `Resume: ${summary.name}`.slice(0, 80),
        agentName: `mobile-${randomBytes(4).toString('hex')}`,
        piArgs: ['--session', canonical],
      });
      return { paneId: started.paneId };
    });
  }

  async rename(paneId: string, name: string, expectedPath?: string): Promise<void> {
    const clean = normalizeSessionName(name);
    const agent = await this.resolveTarget(paneId, expectedPath);
    // `/name` is typed into Pi's editor. A blocked approval dialog owns the keyboard,
    // so sending it there could select an unrelated approval option.
    assertCondition(
      agent.agent_status !== 'blocked' && agent.agent_status !== 'unknown',
      409,
      'agent_not_ready',
      `Pi is ${agent.agent_status}; resolve the pending dialog before renaming.`,
    );
    // Pi's own /name command appends a session_info entry, so the name survives a resume.
    await this.herdr.prompt(agent.pane_id, `/name ${clean}`);
    await this.herdr.rename(agent.pane_id, clean);
    this.store.invalidateHistory();
  }

  private assertCanPrompt(agent: HerdrAgent): void {
    assertCondition(
      agent.agent_status === 'idle' ||
        agent.agent_status === 'done' ||
        agent.agent_status === 'error',
      409,
      'agent_not_idle',
      `Pi is ${agent.agent_status}; prompts are accepted only while idle, done, or after an error.`,
    );
  }

  /**
   * Switches a live session's model and/or thinking level through Pi's own `/model` and
   * `/thinking` commands, so the change is recorded in the JSONL branch like an
   * interactive one. Both commands are typed into Pi's editor, so a blocked approval
   * dialog or a running turn must be rejected first.
   *
   * Validation is synchronous; delivery is not. A slash command never starts a turn, so
   * `send` waits out its settle timeout (about five seconds) on every command. The
   * commands are therefore typed by a background chain serialized per pane, and the JSONL
   * watcher surfaces the recorded `model_change`/`thinking_level_change` to open
   * clients. The caller owns `delivery`: the API attaches a log catch and answers
   * immediately, because the UI reads the change back from Pi's file, not from the
   * response.
   */
  async changeModel(
    paneId: string,
    input: ChangeSessionModelInput,
    expectedPath?: string,
  ): Promise<{ delivery: Promise<void> }> {
    const model = input.model?.trim();
    const thinkingLevel = input.thinkingLevel;
    assertCondition(
      Boolean(model || thinkingLevel),
      400,
      'invalid_model_change',
      'Choose a model or a thinking level.',
    );
    const agent = await this.resolveTarget(paneId, expectedPath);
    this.assertCanPrompt(agent);
    const commands: string[] = [];
    if (model) {
      await this.assertModelAvailable(model);
      commands.push(`/model ${model}`);
    }
    if (thinkingLevel) {
      // Typed after the model so the requested effort is not clamped by the old model's
      // capabilities; Pi still clamps it to the new model's supported levels.
      commands.push(`/thinking ${thinkingLevel}`);
    }
    const delivery = this.serializeSessionMutation(agent.pane_id, async () => {
      for (const command of commands) await this.herdr.fire(agent.pane_id, command);
    });
    return { delivery };
  }

  /**
   * Pi only selects a model when the argument resolves exactly; otherwise it opens its
   * own interactive picker, which this PWA cannot drive and which would leave the
   * terminal waiting for input. The catalog is the same machine-local list the picker
   * offers, so an exact match here is what Pi will select there.
   */
  private async assertModelAvailable(model: string): Promise<void> {
    const available = await this.models.list().catch(() => {
      throw new ServiceError(
        503,
        'model_catalog_unavailable',
        'The Pi model catalog is unavailable. Try again, or change the model in the terminal.',
      );
    });
    assertCondition(
      available.some((candidate) => `${candidate.provider}/${candidate.id}` === model),
      400,
      'unknown_model',
      'Choose a model from the Pi catalog on this machine.',
    );
  }

  /**
   * Discover the slash commands advertised for a selected project before a session exists.
   * The project boundary is validated first so the endpoint never probes arbitrary paths;
   * discovery only drives the New Session palette, and execution re-checks the catalog and
   * policy after the session starts.
   */
  async projectCommands(cwd: string): Promise<SessionCommandInfo[]> {
    const projectPath = await this.validateProject(cwd);
    return this.commandCatalog.list(projectPath);
  }

  /**
   * Discover the slash commands advertised for a live session's working directory.
   * Discovery only drives the UI palette; execution re-checks the catalog and policy.
   */
  async commands(paneId: string, expectedPath?: string): Promise<SessionCommandInfo[]> {
    const agent = await this.resolveTarget(paneId, expectedPath);
    return this.commandCatalog.list(agent.foreground_cwd || agent.cwd || '');
  }

  /**
   * Validate command policy and arguments for a cwd without contacting Herdr Core.
   * `create()` reuses this against the selected project before allocating a workspace;
   * `runCommand()` runs it against the live pane as the authoritative check.
   */
  private async validateCommand(
    cwd: string,
    parsed: ParsedSessionCommand,
    confirm?: boolean,
  ): Promise<SessionCommandInfo> {
    const { name, argument } = parsed;
    const command = await this.commandCatalog.find(cwd, name);
    assertCondition(
      command,
      400,
      'unknown_command',
      `Unknown Pi command /${name}. Choose a command from the palette or use Pi's terminal.`,
    );
    assertCondition(
      command.policy !== 'unavailable',
      400,
      'command_unavailable',
      command.reason ?? `/${name} cannot run from Hurrdurr. Use Pi's terminal instead.`,
    );
    const requireConfirmation = () => {
      if (command.policy !== 'confirm') return;
      assertCondition(
        confirm === true,
        400,
        'confirmation_required',
        `Confirm /${name} before running it.`,
      );
    };
    const requireArgument = () => {
      assertCondition(
        argument.length > 0,
        400,
        'argument_required',
        `/${name} requires ${command.argumentHint ?? 'an argument'}.`,
      );
    };

    if (command.source !== 'builtin') {
      requireConfirmation();
      return command;
    }
    if (name === 'name') {
      requireArgument();
      normalizeSessionName(argument);
    } else if (name === 'model') {
      requireArgument();
      await this.assertModelAvailable(argument);
    } else if (name === 'thinking') {
      requireArgument();
      validateThinkingLevel(argument);
    } else if (name === 'compact') {
      requireConfirmation();
    } else if (name === 'reload') {
      assertCondition(
        argument.length === 0,
        400,
        'argument_not_supported',
        '/reload does not take an argument.',
      );
      requireConfirmation();
    } else {
      throw new ServiceError(
        400,
        'command_unavailable',
        `/${name} cannot run from Hurrdurr. Use Pi's terminal instead.`,
      );
    }
    return command;
  }

  /**
   * Run one structured slash command. Raw command-shaped prompt text never reaches Pi
   * through `prompt()`; every command is classified here, validated, and only then typed
   * into Pi's interactive editor through a serialized per-pane chain.
   */
  async runCommand(
    paneId: string,
    input: RunSessionCommandInput,
    expectedPath?: string,
  ): Promise<{ delivery?: Promise<void> }> {
    const parsed = normalizeCommandInput(input);
    const agent = await this.resolveTarget(paneId, expectedPath);
    this.assertCanPrompt(agent);
    const command = await this.validateCommand(
      agent.foreground_cwd || agent.cwd || '',
      parsed,
      input.confirm,
    );
    const { name, argument } = parsed;

    if (command.source !== 'builtin') {
      // Prompt templates and skills expand into a normal visible turn, so they use the
      // regular prompt send path and the Stop button remains available.
      const line = `/${name}${argument ? ` ${argument}` : ''}`;
      await this.herdr.prompt(agent.pane_id, line);
      return {};
    }

    if (name === 'name') {
      await this.rename(agent.pane_id, argument, expectedPath);
      return {};
    }
    if (name === 'model') {
      return this.changeModel(agent.pane_id, { model: argument }, expectedPath);
    }
    if (name === 'thinking') {
      return this.changeModel(
        agent.pane_id,
        { thinkingLevel: validateThinkingLevel(argument) },
        expectedPath,
      );
    }

    const line = name === 'compact' ? `/compact${argument ? ` ${argument}` : ''}` : '/reload';
    const delivery = this.serializeSessionMutation(agent.pane_id, async () => {
      await this.herdr.fire(agent.pane_id, line);
    });
    return { delivery };
  }

  async prompt(
    paneId: string,
    text: string,
    attachments: PromptAttachment[] = [],
    expectedPath?: string,
  ): Promise<void> {
    assertPlainPromptText(text);
    let agent = await this.resolveTarget(paneId, expectedPath);
    this.assertCanPrompt(agent);
    if (attachments.length === 0) {
      await this.herdr.prompt(agent.pane_id, text);
      return;
    }

    const staged = await this.attachments.stage(attachments);
    try {
      // File staging is asynchronous; resolve and authorize the target again immediately before
      // submitting so a pane or session replacement cannot receive another session's upload.
      agent = await this.resolveTarget(paneId, expectedPath);
      this.assertCanPrompt(agent);
      await this.herdr.prompt(agent.pane_id, formatPromptWithAttachments(text, staged.paths));
    } catch (error) {
      await staged.discard().catch(() => undefined);
      throw error;
    }
  }

  async stop(paneId: string, expectedPath?: string): Promise<void> {
    const agent = await this.resolveTarget(paneId, expectedPath);
    await this.herdr.interrupt(agent.pane_id);
  }

  async approvalKeys(paneId: string, keys: string[], expectedPath?: string): Promise<void> {
    assertCondition(keys.length > 0 && keys.length <= 4, 400, 'invalid_keys', 'Invalid keys.');
    assertCondition(
      keys.every((key) => ALLOWED_KEYS.has(key)),
      400,
      'invalid_keys',
      'Key is not allowed.',
    );
    const agent = await this.resolveTarget(paneId, expectedPath);
    assertCondition(
      agent.agent_status === 'blocked' || !piSessionPath(agent),
      409,
      'agent_not_blocked',
      'Terminal input is available only for blocked dialogs or unmapped sessions.',
    );
    await this.herdr.sendKeys(agent.pane_id, keys);
  }

  async close(paneId: string, expectedPath?: string): Promise<void> {
    const agent = await this.resolveTarget(paneId, expectedPath);
    await this.herdr.close(agent.pane_id);
  }
}

/**
 * Matches a live session against active-run counts keyed by canonical parent session path
 * or bare session id. The transcript path is tried first, then the stable Pi id.
 */
function activeCountsFor(
  activeCounts: Map<string, number>,
  path: string | undefined,
  sessionId: string | undefined,
): number | undefined {
  if (path) {
    const count = activeCounts.get(resolve(path)) ?? activeCounts.get(path);
    if (count) return count;
  }
  if (!sessionId) return undefined;
  return activeCounts.get(sessionId) ?? activeCounts.get(resolve(sessionId));
}

function emptyStats() {
  return {
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
      totalTokens: 0,
      cost: 0,
    },
  };
}
