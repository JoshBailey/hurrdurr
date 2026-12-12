import { lstat, open, readFile, readdir, realpath, rm, stat, unlink } from 'node:fs/promises';
import { basename, dirname, relative, resolve } from 'node:path';

import {
  buildSessionProjection,
  calculateContextTokens,
  estimateTokens,
  getLatestCompactionEntry,
  ModelRuntime,
  parseSessionEntries,
  SessionManager,
  type FileEntry,
  type SessionEntry,
  type SessionInfo,
  type SessionProjection,
} from '@earendil-works/pi-coding-agent';

import type {
  ContextUsage,
  DisplayContent,
  MessageItem,
  SessionDetail,
  SessionStats,
  SessionSummary,
  ToolItem,
  TranscriptItem,
  UsageTotals,
} from '../shared/types';
import { ServiceError } from './errors';
import { imageIdFor, type ProjectedImage, type TranscriptImageStore } from './transcript-images';

interface UsageLike {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
  totalTokens?: number;
  cost?: { total?: number };
}

interface MessageLike {
  role?: string;
  content?: unknown;
  timestamp?: number;
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  details?: unknown;
  usage?: UsageLike;
  command?: string;
  output?: string;
  exitCode?: number;
  cancelled?: boolean;
  truncated?: boolean;
  display?: boolean;
  customType?: string;
  stopReason?: string;
  errorMessage?: string;
  provider?: string;
  model?: string;
}

const EMPTY_USAGE: UsageTotals = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
  totalTokens: 0,
  cost: 0,
};

export function historyId(path: string): string {
  return `history:${Buffer.from(path).toString('base64url')}`;
}

function textForDefaultTitle(value: string): string {
  let text = value.replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>/g, ' ').trim();
  for (let depth = 0; depth < 10; depth += 1) {
    const stripped = text.replace(/<([A-Za-z][\w:.-]*)(?:\s[^<>]*?)?>[\s\S]*?<\/\1\s*>/g, ' ');
    if (stripped === text) break;
    text = stripped;
  }
  return text
    .replace(/<\/?[A-Za-z][^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function toHistorySummary(info: SessionInfo): SessionSummary {
  const preview = info.firstMessage.trim().replace(/\s+/g, ' ').slice(0, 180);
  const defaultTitle = textForDefaultTitle(info.firstMessage).slice(0, 180);
  const rawName =
    info.name?.trim().replace(/\s+/g, ' ') || defaultTitle || `Session ${info.id.slice(0, 8)}`;
  const name = rawName.length > 120 ? `${rawName.slice(0, 119)}…` : rawName;
  return {
    id: historyId(info.path),
    kind: 'history',
    sessionId: info.id,
    path: info.path,
    name,
    cwd: info.cwd,
    preview,
    messageCount: info.messageCount,
    modified: info.modified.toISOString(),
  };
}

function emptyUsage(): UsageTotals {
  return { ...EMPTY_USAGE };
}

/**
 * Reads Pi's stable session id from the JSONL header without loading a possibly huge file.
 * Used when the history list does not know a file yet (for example a just-created session), so
 * workspace metadata keyed by the real id is still found.
 */
async function headerSessionId(path: string): Promise<string | undefined> {
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const firstLine = buffer.subarray(0, bytesRead).toString('utf8').split('\n', 1)[0];
    if (!firstLine) return undefined;
    const header = JSON.parse(firstLine) as { type?: unknown; id?: unknown };
    if (header.type !== 'session' || typeof header.id !== 'string' || header.id.length === 0) {
      return undefined;
    }
    return header.id;
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

function addUsage(target: UsageTotals, usage?: UsageLike): void {
  if (!usage) return;
  const input = usage.input ?? 0;
  const output = usage.output ?? 0;
  const cacheRead = usage.cacheRead ?? 0;
  const cacheWrite = usage.cacheWrite ?? 0;
  target.input += input;
  target.output += output;
  target.cacheRead += cacheRead;
  target.cacheWrite += cacheWrite;
  target.reasoning += usage.reasoning ?? 0;
  const hasTokenComponents = [usage.input, usage.output, usage.cacheRead, usage.cacheWrite].some(
    (value) => value !== undefined,
  );
  // Match Pi's session stats instead of trusting provider-specific native total semantics.
  target.totalTokens += hasTokenComponents
    ? input + output + cacheRead + cacheWrite
    : (usage.totalTokens ?? 0);
  target.cost += usage.cost?.total ?? 0;
}

/** Collects the inline image bytes that the projection replaced with a reference. */
export type ProjectedImageSink = (image: ProjectedImage) => void;

function displayContent(content: unknown, onImage?: ProjectedImageSink): DisplayContent[] {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (!Array.isArray(content)) return [];
  return content.flatMap((block): DisplayContent[] => {
    if (!block || typeof block !== 'object') return [];
    const value = block as {
      type?: string;
      text?: unknown;
      thinking?: unknown;
      redacted?: unknown;
      data?: unknown;
      mimeType?: unknown;
    };
    if (value.type === 'text' && typeof value.text === 'string') {
      return [{ type: 'text', text: value.text }];
    }
    if (value.type === 'thinking' && typeof value.thinking === 'string') {
      // Redacted thinking keeps only an opaque signature and blank thinking blocks carry no
      // readable reasoning, so both would render as empty muted paragraphs.
      return value.redacted === true || !value.thinking.trim()
        ? []
        : [{ type: 'thinking', text: value.thinking }];
    }
    if (
      value.type === 'image' &&
      typeof value.data === 'string' &&
      typeof value.mimeType === 'string'
    ) {
      // Inline base64 dominates large transcripts, so the payload carries only the ID and
      // the bytes travel through their own cacheable endpoint; see transcript-images.ts.
      const imageId = imageIdFor(Buffer.from(value.data, 'base64'));
      onImage?.({ id: imageId, mimeType: value.mimeType, data: value.data });
      return [{ type: 'image', imageId, mimeType: value.mimeType }];
    }
    return [];
  });
}

function shouldProjectCustomMessage(display: boolean | undefined, customType: string | undefined) {
  return (
    display === true ||
    customType === 'subagent-notify' ||
    customType === 'subagent-incremental-child-notify'
  );
}

function activeBranch(entries: SessionEntry[]): SessionEntry[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const branch: SessionEntry[] = [];
  const seen = new Set<string>();
  let current = entries.at(-1);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    branch.push(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return branch.reverse();
}

function validAssistantUsage(message: SessionProjection['messages'][number]) {
  if (
    message.role !== 'assistant' ||
    message.stopReason === 'aborted' ||
    message.stopReason === 'error' ||
    !message.usage ||
    calculateContextTokens(message.usage) <= 0
  ) {
    return undefined;
  }
  return message.usage;
}

// Match Pi's footer/compaction estimate using the public projection helpers.
function estimateProjectedContextTokens(
  projection: SessionProjection,
  branch: SessionEntry[],
): number {
  const { messages } = projection;
  let lastUsageIndex: number | undefined;
  let usageTokens = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const usage = validAssistantUsage(messages[index]!);
    if (usage) {
      lastUsageIndex = index;
      usageTokens = calculateContextTokens(usage);
      break;
    }
  }

  if (lastUsageIndex !== undefined) {
    let projectedMessageIndex = 0;
    let usageEntryId: string | undefined;
    for (const entry of projection.entries) {
      const nextMessageIndex = projectedMessageIndex + entry.messages.length;
      if (lastUsageIndex < nextMessageIndex) {
        usageEntryId = entry.sourceEntry.id;
        break;
      }
      projectedMessageIndex = nextMessageIndex;
    }
    const usageEntryIndex = usageEntryId
      ? branch.findIndex((entry) => entry.id === usageEntryId)
      : -1;
    const latestInvalidatingEntryIndex = branch.findLastIndex(
      (entry) => entry.type === 'context_edit' || entry.type === 'compaction',
    );
    if (usageEntryIndex > latestInvalidatingEntryIndex) {
      const trailingTokens = messages
        .slice(lastUsageIndex + 1)
        .reduce((total, message) => total + estimateTokens(message), 0);
      return usageTokens + trailingTokens;
    }
  }

  return messages.reduce((total, message) => total + estimateTokens(message), 0);
}

export function projectContextUsage(
  fileEntries: FileEntry[],
  contextWindow: number,
): ContextUsage | undefined {
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) return undefined;
  const entries = fileEntries.filter((entry): entry is SessionEntry => entry.type !== 'session');
  const branch = activeBranch(entries);
  const projection = buildSessionProjection(entries);
  const latestCompaction = getLatestCompactionEntry(branch);

  if (latestCompaction) {
    const projectedAssistants = new Set(
      projection.entries
        .filter((entry) => entry.messages.some((message) => validAssistantUsage(message)))
        .map((entry) => entry.sourceEntry.id),
    );
    const compactionIndex = branch.findIndex((entry) => entry.id === latestCompaction.id);
    const hasPostCompactionUsage = branch
      .slice(compactionIndex + 1)
      .some((entry) => projectedAssistants.has(entry.id));
    if (!hasPostCompactionUsage) {
      // Pre-compaction response usage describes the old context, not the summarized one.
      return { tokens: null, contextWindow, percent: null };
    }
  }

  const tokens = estimateProjectedContextTokens(projection, branch);
  return { tokens, contextWindow, percent: (tokens / contextWindow) * 100 };
}

function messageItem(
  entry: SessionEntry,
  role: MessageItem['role'],
  content: DisplayContent[],
  message?: MessageLike,
): MessageItem {
  const errorMessage =
    message?.stopReason === 'error'
      ? (message.errorMessage ?? 'Unknown error')
      : message?.errorMessage;
  return {
    id: entry.id,
    type: 'message',
    role,
    content,
    timestamp: message?.timestamp ?? Date.parse(entry.timestamp),
    ...(message?.stopReason ? { stopReason: message.stopReason } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    ...(message?.customType ? { customType: message.customType } : {}),
    ...(message?.details !== undefined ? { details: message.details } : {}),
  };
}

export function projectTranscript(
  fileEntries: FileEntry[],
  summary: SessionSummary,
  onImage?: ProjectedImageSink,
): Pick<SessionDetail, 'items' | 'stats'> {
  const entries = fileEntries.filter((entry): entry is SessionEntry => entry.type !== 'session');
  const items: TranscriptItem[] = [];
  const tools = new Map<string, ToolItem>();
  const usage = emptyUsage();
  let selectedModel: string | undefined;
  let assistantModel: string | undefined;
  let thinkingLevel: string | undefined;

  for (const entry of activeBranch(entries)) {
    if (entry.type === 'model_change') {
      selectedModel = `${entry.provider}/${entry.modelId}`;
      continue;
    }
    if (entry.type === 'thinking_level_change') {
      thinkingLevel = entry.thinkingLevel;
      continue;
    }
    if (entry.type === 'usage') {
      addUsage(usage, entry.usage);
      continue;
    }
    if (entry.type === 'compaction') {
      addUsage(usage, entry.usage);
      items.push(messageItem(entry, 'compaction', displayContent(entry.summary, onImage)));
      continue;
    }
    if (entry.type === 'branch_summary') {
      addUsage(usage, entry.usage);
      items.push(messageItem(entry, 'branchSummary', displayContent(entry.summary, onImage)));
      continue;
    }
    if (entry.type === 'custom_message') {
      if (shouldProjectCustomMessage(entry.display, entry.customType)) {
        items.push(
          messageItem(entry, 'custom', displayContent(entry.content, onImage), {
            customType: entry.customType,
            details: entry.details,
            timestamp: Date.parse(entry.timestamp),
          }),
        );
      }
      continue;
    }
    if (entry.type !== 'message') continue;

    const message = entry.message as unknown as MessageLike;
    if (message.role === 'system') continue;
    if (message.role === 'user') {
      items.push(messageItem(entry, 'user', displayContent(message.content, onImage), message));
      continue;
    }
    if (message.role === 'custom') {
      if (shouldProjectCustomMessage(message.display, message.customType)) {
        items.push(messageItem(entry, 'custom', displayContent(message.content, onImage), message));
      }
      continue;
    }
    if (message.role === 'bashExecution') {
      items.push({
        id: entry.id,
        type: 'bash',
        command: message.command ?? '',
        output: message.output ?? '',
        ...(message.exitCode !== undefined ? { exitCode: message.exitCode } : {}),
        cancelled: message.cancelled ?? false,
        truncated: message.truncated ?? false,
        timestamp: message.timestamp ?? Date.parse(entry.timestamp),
      });
      continue;
    }
    if (message.role === 'toolResult') {
      addUsage(usage, message.usage);
      const callId = message.toolCallId ?? entry.id;
      const tool = tools.get(callId) ?? {
        id: entry.id,
        type: 'tool' as const,
        callId,
        name: message.toolName ?? 'tool',
        arguments: {},
        timestamp: message.timestamp ?? Date.parse(entry.timestamp),
        status: 'completed' as const,
      };
      tool.result = displayContent(message.content, onImage);
      tool.details = message.details;
      tool.isError = message.isError;
      tool.status = message.isError ? 'error' : 'completed';
      if (!tools.has(callId)) {
        tools.set(callId, tool);
        items.push(tool);
      }
      continue;
    }
    if (message.role !== 'assistant') continue;

    addUsage(usage, message.usage);
    if (message.provider && message.model) assistantModel = `${message.provider}/${message.model}`;
    const content = Array.isArray(message.content) ? message.content : [];
    const display = displayContent(content, onImage);
    if (display.length || message.stopReason === 'error' || message.errorMessage) {
      items.push(messageItem(entry, 'assistant', display, message));
    }

    for (const block of content) {
      if (!block || typeof block !== 'object' || block.type !== 'toolCall') continue;
      const call = block as {
        id?: string;
        name?: string;
        arguments?: Record<string, unknown>;
      };
      const callId = call.id ?? entry.id;
      const tool: ToolItem = {
        id: `${entry.id}:${callId}`,
        type: 'tool',
        callId,
        name: call.name ?? 'tool',
        arguments: call.arguments ?? {},
        timestamp: message.timestamp ?? Date.parse(entry.timestamp),
        status: 'running',
      };
      tools.set(callId, tool);
      items.push(tool);
    }
  }

  const stats: SessionStats = {
    ...(selectedModel || assistantModel ? { model: selectedModel ?? assistantModel } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    usage,
  };
  return { items, stats };
}

interface DirectorySessions {
  /** `stat` fingerprint of every file in the directory, in listing order. */
  signature: string;
  sessions: SessionSummary[];
}

export class PiSessionStore {
  private historyCache?: { expires: number; data: SessionSummary[] };
  private historyInFlight?: Promise<SessionSummary[]>;
  private modelRuntime?: Promise<ModelRuntime>;
  private readonly directoryCache = new Map<string, DirectorySessions>();
  private readonly reads = new Map<string, Promise<SessionDetail>>();

  constructor(
    readonly sessionsDir: string,
    private readonly images?: TranscriptImageStore,
  ) {}

  private async contextWindow(model: string | undefined): Promise<number | undefined> {
    const separator = model?.indexOf('/') ?? -1;
    if (!model || separator <= 0) return undefined;
    try {
      this.modelRuntime ??= ModelRuntime.create({
        modelsPath: resolve(dirname(this.sessionsDir), 'models.json'),
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      const runtime = await this.modelRuntime;
      return runtime.getModel(model.slice(0, separator), model.slice(separator + 1))?.contextWindow;
    } catch {
      // A model configuration problem must not make the transcript unavailable.
      this.modelRuntime = undefined;
      return undefined;
    }
  }

  /**
   * Pi can append metadata such as a session name between bootstrap reads.
   *
   * Only the assembled result is dropped: the per-directory cache revalidates itself from
   * file stats, so a write to one session does not force every stored session to be re-parsed.
   */
  invalidateHistory(): void {
    this.historyCache = undefined;
  }

  async listHistory(): Promise<SessionSummary[]> {
    if (this.historyCache && this.historyCache.expires > Date.now()) {
      return this.historyCache.data;
    }
    if (this.historyInFlight) return this.historyInFlight;
    this.historyInFlight = this.loadHistory();
    try {
      const data = await this.historyInFlight;
      this.historyCache = { data, expires: Date.now() + 1000 };
      return data;
    } finally {
      this.historyInFlight = undefined;
    }
  }

  private async loadHistory(): Promise<SessionSummary[]> {
    try {
      const entries = await readdir(this.sessionsDir, { withFileTypes: true });
      const directories = entries
        .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
        .map((entry) => resolve(this.sessionsDir, entry.name));
      // Pi never deletes session directories under this root, but pruning keeps a removed
      // directory from holding its summaries in memory forever.
      for (const cached of this.directoryCache.keys()) {
        if (!directories.includes(cached)) this.directoryCache.delete(cached);
      }
      const groups = await Promise.all(
        directories.map((directory) => this.directorySessions(directory)),
      );
      return groups.flat().sort((a, b) => b.modified.localeCompare(a.modified));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }

  /**
   * Summaries for one session directory, reused while its files are untouched.
   *
   * `SessionManager.listAll` streams and parses every line of every session file to derive
   * names, previews, and message counts. Pi only ever appends, so a `stat` fingerprint of the
   * directory is enough to prove the previous result is still current. Without this, a single
   * write anywhere under the session root re-parsed the entire (100+ MB) history.
   */
  private async directorySessions(directory: string): Promise<SessionSummary[]> {
    let files: string[];
    try {
      files = (await readdir(directory)).filter((file) => file.endsWith('.jsonl')).sort();
    } catch {
      return [];
    }
    const signature = (
      await Promise.all(
        files.map(async (file) => {
          const path = resolve(directory, file);
          const info = await stat(path).catch(() => undefined);
          return info ? `${path}:${info.mtimeMs}:${info.size}` : `${path}:missing`;
        }),
      )
    ).join('|');
    const cached = this.directoryCache.get(directory);
    if (cached?.signature === signature) return cached.sessions;
    const sessions = (await SessionManager.listAll(directory)).map(toHistorySummary);
    this.directoryCache.set(directory, { signature, sessions });
    return sessions;
  }

  /**
   * Permanently removes one Pi conversation and the artifacts Pi keeps beside it.
   *
   * The JSONL file is the authoritative conversation, so unlinking it is what makes a session
   * disappear from history. Caches are dropped here rather than waiting for the watcher: the
   * assembled history result lives for 1s and per-directory summaries are keyed by a file-stat
   * fingerprint that only refreshes on the next read.
   */
  async remove(path: string): Promise<void> {
    const canonical = await this.validatePath(path);
    await unlink(canonical);
    await this.removeArtifacts(canonical);
    this.directoryCache.delete(dirname(canonical));
    this.historyCache = undefined;
  }

  /**
   * Pi stores subagent runs in `<session-basename>/` beside `<session-basename>.jsonl`.
   * That directory is session-owned, so deleting the conversation must delete it too; a
   * symlink is left alone because it may point outside the session root.
   */
  private async removeArtifacts(sessionPath: string): Promise<void> {
    const artifacts = sessionPath.slice(0, -'.jsonl'.length);
    let info;
    try {
      info = await lstat(artifacts);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    if (!info.isDirectory() || info.isSymbolicLink()) return;
    const canonical = await realpath(artifacts);
    const rel = relative(resolve(this.sessionsDir), canonical);
    if (rel === '' || rel.startsWith('..')) return;
    await rm(canonical, { recursive: true, force: true });
  }

  async validatePath(path: string): Promise<string> {
    const resolved = resolve(path);
    const root = resolve(this.sessionsDir);
    const rel = relative(root, resolved);
    if (!resolved.endsWith('.jsonl') || rel.startsWith('..') || relative(root, resolved) === '') {
      throw new ServiceError(400, 'invalid_session_path', 'Not a Pi session file.');
    }
    let canonical: string;
    try {
      canonical = await realpath(resolved);
      const info = await stat(canonical);
      if (!info.isFile()) throw new Error('not a file');
    } catch {
      throw new ServiceError(404, 'session_not_found', 'Pi session file not found.');
    }
    const canonicalRel = relative(root, canonical);
    if (canonicalRel.startsWith('..') || canonicalRel === '') {
      throw new ServiceError(400, 'invalid_session_path', 'Session file escapes Pi storage.');
    }
    return canonical;
  }

  /** Non-throwing `validatePath`: true only for an existing session file under the root. */
  async isSessionFile(path: string): Promise<boolean> {
    try {
      await this.validatePath(path);
      return true;
    } catch {
      return false;
    }
  }

  async sessionPathForId(id: string): Promise<string | undefined> {
    return (await this.listHistory()).find((item) => item.sessionId === id)?.path;
  }

  async summary(path: string): Promise<SessionSummary> {
    const summaries = await this.listHistory();
    const existing = summaries.find((item) => item.path === path);
    if (existing) return existing;
    const info = await stat(path);
    return {
      id: historyId(path),
      kind: 'history',
      sessionId: (await headerSessionId(path)) ?? basename(path, '.jsonl'),
      path,
      name: basename(path, '.jsonl'),
      cwd: '',
      preview: '',
      messageCount: 0,
      modified: info.mtime.toISOString(),
    };
  }

  async read(path: string, summary?: SessionSummary): Promise<SessionDetail> {
    // Several devices routinely open the same session at once (a resume wakes every
    // installed PWA), and a large transcript costs 100 ms plus megabytes of JSON to build.
    // Sharing the in-flight read keeps that from happening once per device.
    const key = `${path}\u0000${summary?.id ?? ''}\u0000${summary?.modified ?? ''}`;
    const inFlight = this.reads.get(key);
    if (inFlight) return inFlight;
    const pending = this.readSession(path, summary);
    this.reads.set(key, pending);
    try {
      return await pending;
    } finally {
      this.reads.delete(key);
    }
  }

  private async readSession(path: string, summary?: SessionSummary): Promise<SessionDetail> {
    const actualSummary = summary ?? (await this.summary(path));
    let content: string;
    try {
      content = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { summary: actualSummary, items: [], stats: { usage: emptyUsage() } };
      }
      throw error;
    }

    const lines = content.split(/\r?\n/).filter((line) => line.trim());
    const validLines: string[] = [];
    for (const [index, line] of lines.entries()) {
      try {
        JSON.parse(line);
        validLines.push(line);
      } catch (error) {
        if (index !== lines.length - 1) throw error;
        // Pi may be in the middle of appending the final JSONL record.
      }
    }
    const fileEntries = parseSessionEntries(validLines.join('\n'));
    const images: ProjectedImage[] = [];
    const projected = projectTranscript(fileEntries, actualSummary, (image) => images.push(image));
    // Store the bytes the projection replaced with an ID before answering, so the client can
    // load every image it is about to be told about.
    if (this.images && images.length > 0) await this.images.persist(images);
    const contextWindow = await this.contextWindow(projected.stats.model);
    const contextUsage = contextWindow
      ? projectContextUsage(fileEntries, contextWindow)
      : undefined;
    return {
      summary: actualSummary,
      ...projected,
      stats: { ...projected.stats, ...(contextUsage ? { contextUsage } : {}) },
    };
  }
}
