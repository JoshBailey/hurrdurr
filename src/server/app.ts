import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import fastifyCompress from '@fastify/compress';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';

import {
  BASE64_PATTERN,
  MAX_ATTACHMENT_BASE64_LENGTH,
  MAX_ATTACHMENT_COUNT,
  MAX_TOTAL_ATTACHMENT_BYTES,
  PROMPT_BODY_LIMIT_BYTES,
} from '../shared/attachments';
import { MAX_FILE_PATH_LENGTH } from '../shared/file-links';
import { TRANSCRIPT_IMAGE_ID_PATTERN } from '../shared/images';
import { testNotice } from '../shared/notifications';
import { MAX_SESSION_CLEANUP, THINKING_LEVELS, type ServerEvent } from '../shared/types';
import type { AppConfig } from './config';
import { ServiceError } from './errors';
import { SessionFileWatcher } from './file-watcher';
import { HerdrCommandError, HerdrClient } from './herdr';
import { FILE_CONTENT_SECURITY_POLICY, LocalFileService } from './local-files';
import { PiCommandCatalog } from './pi-commands';
import { PiModelCatalog } from './pi-models';
import { PiSettingsStore } from './pi-settings';
import { PiSessionStore } from './pi-sessions';
import { PromptAttachmentStore } from './prompt-attachments';
import { PUSH_EVENT_KINDS, PushEventLog } from './push-events';
import { PushService, type PushSender } from './push-service';
import { RepositoryService } from './repositories';
import { SessionService } from './session-service';
import { SessionWorkspaceStore } from './session-workspaces';
import { StatusMonitor } from './status-monitor';
import { SubagentRunStore } from './subagent-run-state';
import { TranscriptImageStore } from './transcript-images';

const targetSchema = z.object({ expectedPath: z.string().max(4096).optional() });
// Pi resolves fuzzy patterns such as `sonnet` or `provider/id`. Reject values that
// look like another CLI flag so a model can never introduce Pi arguments.
const modelPattern = z
  .string()
  .trim()
  .max(200)
  .regex(/^[A-Za-z0-9~*._/@:+][A-Za-z0-9._/@:*+~-]*$/, 'Model must be a Pi model pattern or ID.');
const sessionCommandSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[A-Za-z0-9][A-Za-z0-9:_-]*$/, 'Use a command name without the leading slash.'),
  argument: z
    .string()
    .trim()
    .max(2_000)
    .refine(
      (value) => !/[\u0000-\u001f\u007f]/.test(value),
      'Command arguments cannot contain control characters.',
    )
    .default(''),
  confirm: z.boolean().optional(),
});
const createSchema = z
  .object({
    cwd: z.string().min(1).max(4096),
    name: z.string().trim().max(100).optional(),
    model: modelPattern.optional(),
    initialPrompt: z.string().trim().max(100_000).optional(),
    initialCommand: sessionCommandSchema.optional(),
  })
  .superRefine((input, context) => {
    if (input.initialPrompt !== undefined && input.initialCommand !== undefined) {
      context.addIssue({
        code: 'custom',
        message: 'Provide either initialPrompt or initialCommand, not both.',
      });
    }
  });
const createRepositorySchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Enter a repository name.')
    .max(100, 'Repository names are limited to 100 characters.')
    .regex(
      /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
      'Use letters, digits, dots, underscores, or hyphens, starting with a letter or digit.',
    ),
  visibility: z.enum(['private', 'public']).optional(),
});
const resumeSchema = z.object({ path: z.string().min(1).max(4096) });
const promptAttachmentSchema = z.object({
  name: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(100),
  data: z
    .string()
    .min(4)
    .max(MAX_ATTACHMENT_BASE64_LENGTH)
    .regex(BASE64_PATTERN, 'Attachment data must be valid base64.'),
});
const runCommandSchema = targetSchema.extend(sessionCommandSchema.shape);
const promptSchema = targetSchema
  .extend({
    text: z.string().trim().max(100_000).default(''),
    attachments: z.array(promptAttachmentSchema).max(MAX_ATTACHMENT_COUNT).default([]),
  })
  .superRefine((input, context) => {
    if (!input.text && input.attachments.length === 0) {
      context.addIssue({
        code: 'custom',
        message: 'Enter a message or attach at least one file.',
      });
    }
    const encodedBytes = input.attachments.reduce((total, attachment) => {
      const padding = attachment.data.endsWith('==') ? 2 : attachment.data.endsWith('=') ? 1 : 0;
      return total + (attachment.data.length / 4) * 3 - padding;
    }, 0);
    if (encodedBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
      context.addIssue({
        code: 'custom',
        message: 'Attachments exceed the combined per-prompt size limit.',
      });
    }
  });
const keysSchema = targetSchema.extend({ keys: z.array(z.string().max(20)).min(1).max(4) });
const changeModelSchema = targetSchema
  .extend({
    model: modelPattern.optional(),
    thinkingLevel: z.enum(THINKING_LEVELS).optional(),
  })
  .refine((input) => Boolean(input.model || input.thinkingLevel), {
    message: 'Choose a model or a thinking level.',
  });
const agentNamePattern = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
    'Use letters, digits, dots, underscores, or hyphens, starting with a letter or digit.',
  );
const providerPattern = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'Provider must be a Pi provider ID.');
const subagentOverrideSchema = z
  .object({
    agent: agentNamePattern,
    model: z
      .union([modelPattern, z.literal(false)])
      .nullable()
      .optional(),
    defaultProvider: z
      .union([providerPattern, z.literal(false)])
      .nullable()
      .optional(),
    thinking: z
      .union([z.enum(THINKING_LEVELS), z.literal(false)])
      .nullable()
      .optional(),
    remove: z.boolean().optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      input.remove === true &&
      (input.model !== undefined ||
        input.defaultProvider !== undefined ||
        input.thinking !== undefined)
    ) {
      context.addIssue({
        code: 'custom',
        message: 'Removing a subagent override cannot be combined with other changes.',
      });
    }
  });
const subagentOverridesSchema = z
  .array(subagentOverrideSchema)
  .superRefine((overrides, context) => {
    const seen = new Set<string>();
    for (const [index, override] of overrides.entries()) {
      if (seen.has(override.agent)) {
        context.addIssue({
          code: 'custom',
          message: `Duplicate subagent override for "${override.agent}".`,
          path: [index, 'agent'],
        });
      }
      seen.add(override.agent);
    }
  });
const updateSubagentsSchema = z
  .object({
    defaultModel: modelPattern.nullable().optional(),
    defaultProvider: providerPattern.nullable().optional(),
    defaultThinking: z.enum(THINKING_LEVELS).nullable().optional(),
    maxThinking: z.enum(THINKING_LEVELS).nullable().optional(),
    disableThinking: z.boolean().optional(),
    overrides: subagentOverridesSchema.optional(),
  })
  .strict();
const updateSettingsSchema = z.object({
  defaultModel: modelPattern.nullable().optional(),
  defaultThinkingLevel: z.enum(THINKING_LEVELS).nullable().optional(),
  subagents: updateSubagentsSchema.optional(),
});
const renameSchema = targetSchema.extend({
  name: z
    .string()
    .trim()
    .min(1, 'Enter a session name.')
    .max(100, 'Session names are limited to 100 characters.')
    .regex(/^[^\u0000-\u001f\u007f]+$/, 'Session names cannot contain control characters.'),
});
const closeSchema = targetSchema.extend({ confirm: z.literal(true) });
const archiveWorkspaceSchema = resumeSchema.extend({
  confirm: z.literal(true),
  // Ignored build output such as node_modules cannot be kept when the worktree is removed.
  discardIgnored: z.boolean().optional(),
});
const deleteSessionSchema = resumeSchema.extend({
  confirm: z.literal(true),
  // Unmerged session commits are discarded only after the client escalates its confirmation.
  discard: z.boolean().optional(),
});
const cleanupSessionsSchema = z.object({
  paths: z.array(z.string().min(1).max(4096)).min(1).max(MAX_SESSION_CLEANUP),
  confirm: z.literal(true),
  discard: z.boolean().optional(),
});
const paneParamsSchema = z.object({ paneId: z.string().min(1).max(100) });
const imageParamsSchema = z.object({ imageId: z.string().regex(TRANSCRIPT_IMAGE_ID_PATTERN) });
// Push endpoints are capability URLs handed out by the browser's push service; anything
// that is not HTTPS could never deliver, so reject it instead of storing dead state.
const pushEndpointSchema = z
  .string()
  .min(16)
  .max(2048)
  .refine((value) => {
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Push endpoints must be HTTPS URLs.');
const pushSubscriptionSchema = z.object({
  endpoint: pushEndpointSchema,
  keys: z.object({ p256dh: z.string().min(16).max(200), auth: z.string().min(8).max(100) }),
});
const pushRemoveSchema = z.object({ endpoint: pushEndpointSchema });
const pushEventSchema = z.object({
  kind: z.enum(PUSH_EVENT_KINDS),
  detail: z.string().max(300).optional(),
  at: z.string().max(40).optional(),
});
const expectedPathQuerySchema = z.object({ expectedPath: z.string().max(4096).optional() });
const historyQuerySchema = z.object({ path: z.string().min(1).max(4096) });
const projectCommandsQuerySchema = z.object({ path: z.string().min(1).max(4096) });
const absolutePathString = (label: string) =>
  z
    .string()
    .max(MAX_FILE_PATH_LENGTH)
    .refine(
      (value) => !/[\u0000-\u001f\u007f]/.test(value),
      `${label} contains control characters.`,
    );
const fileQuerySchema = z.object({
  path: absolutePathString('Path').min(1),
  cwd: absolutePathString('Working directory').optional(),
});

const APP_CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";

function writeEvent(reply: FastifyReply, event: ServerEvent): void {
  reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
}

function allowedOrigin(request: FastifyRequest, config: AppConfig): boolean {
  const origin = request.headers.origin;
  if (!origin) return true;
  const allowed = new Set(
    [
      config.publicOrigin,
      'http://127.0.0.1:5173',
      'http://localhost:5173',
      `${request.protocol}://${request.headers.host}`,
    ].filter((value): value is string => Boolean(value)),
  );
  return allowed.has(origin.replace(/\/$/, ''));
}

export interface AppDependencies {
  /** Overrides push delivery so API tests never reach a real push service. */
  sendPush?: PushSender;
}

export async function buildApp(config: AppConfig, dependencies: AppDependencies = {}) {
  const app = Fastify({ logger: true, bodyLimit: 256 * 1024 });
  // Transcripts and bootstrap payloads are large JSON documents; over a tailnet, and
  // especially over cellular, sending them uncompressed dominated load times. Binary and
  // image responses are excluded by the plugin's default content-type filter, and the SSE
  // stream is explicitly not compressed because it must not be buffered.
  await app.register(fastifyCompress, { global: true, threshold: 1024, encodings: ['br', 'gzip'] });
  const images = new TranscriptImageStore(resolve(config.stateDir, 'images'));
  const store = new PiSessionStore(config.piSessionsDir, images);
  const herdr = new HerdrClient(
    config.herdrBin,
    (id) => store.sessionPathForId(id),
    resolve(config.piAgentDir, 'bin', 'pi'),
  );
  const models = new PiModelCatalog(resolve(config.piAgentDir, 'bin', 'pi'));
  const settings = new PiSettingsStore(config.piAgentDir, models);
  const service = new SessionService(
    config.projectsRoot,
    herdr,
    store,
    new SessionWorkspaceStore(config.stateDir),
    models,
    new PromptAttachmentStore(resolve(config.stateDir, 'attachments')),
    new PiCommandCatalog(config.piAgentDir),
    new SubagentRunStore(config.subagentRunsRoot, config.piSessionsDir),
  );
  const repositories = new RepositoryService(config.projectsRoot, config.ghBin);
  const files = new LocalFileService(config.fileRoots);
  const watcher = new SessionFileWatcher();
  // Names are appended as session_info entries, which do not change the live revision.
  // Drop the short history cache whenever Pi writes so the next bootstrap sees them.
  watcher.on('changed', () => store.invalidateHistory());
  // A watcher failure only pauses live transcript updates; the SSE poll still reports
  // session changes and the next request re-reads JSONL. Log it and keep serving.
  watcher.on('watch-error', (error: unknown) => {
    app.log.error({ err: error }, 'Pi session file watcher failed to observe a change');
  });
  const push = await PushService.open(config.stateDir, config.pushSubject, {
    ...(dependencies.sendPush ? { send: dependencies.sendPush } : {}),
    warning: (message) => app.log.warn(message),
  });
  const pushEvents = new PushEventLog();
  // Lives on the server because a suspended phone observes nothing; see status-monitor.
  const monitor = new StatusMonitor(
    () => service.liveRevision(),
    () => service.liveSessions(),
    push,
    app.log,
  );

  app.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !allowedOrigin(request, config)) {
      throw new ServiceError(403, 'origin_rejected', 'Request origin is not allowed.');
    }
  });
  app.addHook('onSend', async (_request, reply) => {
    reply
      .header('X-Content-Type-Options', 'nosniff')
      .header('Referrer-Policy', 'no-referrer')
      .header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    // Handlers may need a stricter policy for their own body (the file endpoint
    // serves sandboxed downloads), so only provide the application default here.
    if (!reply.hasHeader('content-security-policy')) {
      reply.header('Content-Security-Policy', APP_CONTENT_SECURITY_POLICY);
    }
  });

  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/bootstrap', async () => service.bootstrap());
  app.post('/api/projects', async (request, reply) => {
    const project = await repositories.create(createRepositorySchema.parse(request.body));
    reply.code(201);
    return { ok: true, project };
  });
  app.get('/api/projects/commands', async (request) => {
    const { path } = projectCommandsQuerySchema.parse(request.query);
    return { commands: await service.projectCommands(path) };
  });
  app.get('/api/push/key', async () => ({ publicKey: push.publicKey }));
  app.post('/api/push/subscriptions', async (request) => {
    const subscription = await push.addSubscription(pushSubscriptionSchema.parse(request.body));
    return { id: subscription.id };
  });
  app.delete('/api/push/subscriptions', async (request) => {
    const { endpoint } = pushRemoveSchema.parse(request.body);
    return { removed: await push.removeSubscription(endpoint) };
  });
  app.post('/api/push/test', async () => {
    if (!push.hasSubscriptions()) {
      throw new ServiceError(
        409,
        'no_push_subscriptions',
        'Enable notifications on a device before sending a test notification.',
      );
    }
    const result = await push.send(testNotice());
    app.log.info({ result }, 'Test push sent');
    return result;
  });
  // Devices report what actually happened after a push: the push service's 2xx only
  // proves it accepted the message, not that a phone woke up and displayed it.
  app.get('/api/push/events', async () => ({ events: pushEvents.recent() }));
  app.post('/api/push/events', async (request) => {
    const event = pushEvents.record(pushEventSchema.parse(request.body));
    app.log.info({ pushEvent: event }, 'Push event reported by a device');
    return { ok: true };
  });
  app.get('/api/files', async (request, reply) => {
    const { path, cwd } = fileQuerySchema.parse(request.query);
    const file = await files.read(path, cwd);
    reply
      .header('Content-Type', file.contentType)
      .header('Content-Length', file.data.byteLength)
      .header('Content-Disposition', file.disposition)
      .header('Cross-Origin-Resource-Policy', 'same-origin')
      .header('Content-Security-Policy', FILE_CONTENT_SECURITY_POLICY)
      // Overrides the API-wide `no-store` for repeat views of the same screenshot.
      .header('Cache-Control', 'private, max-age=60');
    return reply.send(file.data);
  });
  // Transcript images live in Pi's JSONL as base64. Serving them from their own
  // content-addressed URL keeps the transcript payload small and lets the browser cache
  // each image forever instead of re-downloading it with every refresh.
  app.get('/api/images/:imageId', async (request, reply) => {
    const { imageId } = imageParamsSchema.parse(request.params);
    const image = await images.read(imageId);
    if (!image) throw new ServiceError(404, 'image_not_found', 'Transcript image not found.');
    reply
      .header('Content-Type', image.contentType)
      .header('Content-Length', image.data.byteLength)
      .header('Cross-Origin-Resource-Policy', 'same-origin')
      // The ID is a digest of the bytes, so a client may keep it indefinitely.
      .header('Cache-Control', 'private, max-age=31536000, immutable');
    return reply.send(image.data);
  });
  app.get('/api/models', async () => {
    try {
      return { models: await models.list() };
    } catch (error) {
      // The model field accepts free text, so an unavailable catalog only removes
      // suggestions. Report the cause without failing session creation.
      app.log.warn({ err: error }, 'Pi model catalog unavailable');
      return { models: [] };
    }
  });
  app.get('/api/settings', async () => settings.read());
  app.put('/api/settings', async (request) =>
    settings.update(updateSettingsSchema.parse(request.body)),
  );
  app.get('/api/sessions/live/:paneId', async (request) => {
    const { paneId } = paneParamsSchema.parse(request.params);
    const { expectedPath } = expectedPathQuerySchema.parse(request.query);
    return service.liveDetail(paneId, expectedPath);
  });
  app.get('/api/sessions/live/:paneId/commands', async (request) => {
    const { paneId } = paneParamsSchema.parse(request.params);
    const { expectedPath } = expectedPathQuerySchema.parse(request.query);
    return { commands: await service.commands(paneId, expectedPath) };
  });
  app.get('/api/sessions/history', async (request) => {
    const { path } = historyQuerySchema.parse(request.query);
    return service.historyDetail(path);
  });
  app.get('/api/sessions/live/:paneId/diff', async (request) => {
    const { paneId } = paneParamsSchema.parse(request.params);
    const { expectedPath } = expectedPathQuerySchema.parse(request.query);
    return service.liveDiff(paneId, expectedPath);
  });
  app.get('/api/sessions/history/diff', async (request) => {
    const { path } = historyQuerySchema.parse(request.query);
    return service.historyDiff(path);
  });
  app.post('/api/sessions/history/workspace/archive', async (request) => {
    const { path, discardIgnored } = archiveWorkspaceSchema.parse(request.body);
    return service.archiveWorkspace(path, discardIgnored ?? false);
  });
  app.post('/api/sessions/history/delete', async (request) => {
    const { path, discard } = deleteSessionSchema.parse(request.body);
    await service.deleteSession(path, discard ?? false);
    return { ok: true };
  });
  app.post('/api/sessions/history/cleanup', async (request) => {
    const { paths, discard } = cleanupSessionsSchema.parse(request.body);
    return service.cleanupSessions(paths, discard ?? false);
  });
  app.post('/api/sessions', async (request, reply) => {
    const { paneId, delivery } = await service.create(createSchema.parse(request.body));
    if (delivery) {
      void delivery.catch((error: unknown) => {
        app.log.warn({ err: error, paneId }, 'Pi initial command delivery failed');
      });
    }
    reply.code(201);
    return { ok: true, paneId };
  });
  app.post('/api/sessions/resume', async (request, reply) => {
    const result = await service.resume(resumeSchema.parse(request.body).path);
    reply.code(201);
    return { ok: true, ...result };
  });
  app.post(
    '/api/sessions/live/:paneId/prompt',
    { bodyLimit: PROMPT_BODY_LIMIT_BYTES },
    async (request) => {
      const { paneId } = paneParamsSchema.parse(request.params);
      const { text, attachments, expectedPath } = promptSchema.parse(request.body);
      await service.prompt(paneId, text, attachments, expectedPath);
      return { ok: true };
    },
  );
  app.post('/api/sessions/live/:paneId/command', async (request) => {
    const { paneId } = paneParamsSchema.parse(request.params);
    const { name, argument, confirm, expectedPath } = runCommandSchema.parse(request.body);
    const { delivery } = await service.runCommand(
      paneId,
      { name, argument, confirm },
      expectedPath,
    );
    if (delivery) {
      void delivery.catch((error: unknown) => {
        app.log.warn({ err: error, paneId, command: name }, 'Pi command delivery failed');
      });
    }
    return { ok: true };
  });
  app.post('/api/sessions/live/:paneId/name', async (request) => {
    const { paneId } = paneParamsSchema.parse(request.params);
    const { name, expectedPath } = renameSchema.parse(request.body);
    await service.rename(paneId, name, expectedPath);
    return { ok: true };
  });
  app.post('/api/sessions/live/:paneId/model', async (request) => {
    const { paneId } = paneParamsSchema.parse(request.params);
    const { model, thinkingLevel, expectedPath } = changeModelSchema.parse(request.body);
    // Validation runs before the response; the slash commands themselves are typed by a
    // background chain because `send` waits out a settle that a turnless command never
    // reaches. Pi's JSONL and the watcher carry the result back to the UI.
    const { delivery } = await service.changeModel(paneId, { model, thinkingLevel }, expectedPath);
    void delivery.catch((error: unknown) => {
      app.log.warn({ err: error, paneId }, 'Pi model/thinking command delivery failed');
    });
    return { ok: true };
  });
  app.post('/api/sessions/live/:paneId/stop', async (request) => {
    const { paneId } = paneParamsSchema.parse(request.params);
    const { expectedPath } = targetSchema.parse(request.body ?? {});
    await service.stop(paneId, expectedPath);
    return { ok: true };
  });
  app.post('/api/sessions/live/:paneId/keys', async (request) => {
    const { paneId } = paneParamsSchema.parse(request.params);
    const { keys, expectedPath } = keysSchema.parse(request.body);
    await service.approvalKeys(paneId, keys, expectedPath);
    return { ok: true };
  });
  app.post('/api/sessions/live/:paneId/close', async (request) => {
    const { paneId } = paneParamsSchema.parse(request.params);
    const { expectedPath } = closeSchema.parse(request.body);
    await service.close(paneId, expectedPath);
    return { ok: true };
  });

  app.get('/api/events', async (request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.write(': connected\n\n');
    writeEvent(reply, { type: 'ready' });

    let previousRevision = '';
    let polling = false;
    const poll = async () => {
      if (polling) return;
      polling = true;
      try {
        const revision = await service.liveRevision();
        if (previousRevision && revision !== previousRevision) {
          writeEvent(reply, { type: 'sessions-changed' });
        }
        previousRevision = revision;
      } catch {
        // The next bootstrap request reports the actual Herdr Core error.
      } finally {
        polling = false;
      }
    };
    const interval = setInterval(poll, 2000);
    interval.unref();
    const onFileChange = (path: string) => writeEvent(reply, { type: 'transcript-changed', path });
    watcher.on('changed', onFileChange);
    request.raw.on('close', () => {
      clearInterval(interval);
      watcher.off('changed', onFileChange);
    });
  });

  app.addHook('onReady', async () => {
    watcher.start(config.piSessionsDir);
    monitor.start();
  });
  app.addHook('onClose', async () => {
    monitor.stop();
    await watcher.close();
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ServiceError) {
      reply.code(error.statusCode).send({ error: { code: error.code, message: error.message } });
      return;
    }
    if (error instanceof ZodError) {
      reply.code(400).send({
        error: { code: 'invalid_request', message: error.issues[0]?.message ?? 'Invalid request.' },
      });
      return;
    }
    if (error instanceof HerdrCommandError) {
      const status = ['agent_blocked', 'agent_not_ready', 'pane_gone', 'blocked'].includes(
        error.code,
      )
        ? 409
        : 502;
      reply.code(status).send({ error: { code: error.code, message: error.message } });
      return;
    }
    if (
      typeof error === 'object' &&
      error !== null &&
      'statusCode' in error &&
      typeof error.statusCode === 'number' &&
      error.statusCode >= 400 &&
      error.statusCode < 500 &&
      'message' in error &&
      typeof error.message === 'string'
    ) {
      reply.code(error.statusCode).send({
        error: { code: 'invalid_request', message: error.message },
      });
      return;
    }
    app.log.error(error);
    reply.code(500).send({ error: { code: 'internal_error', message: 'Internal server error.' } });
  });

  if (config.production) {
    const clientRoot = resolve('dist/client');
    if (!existsSync(clientRoot)) throw new Error('Missing dist/client; run npm run build first.');
    await app.register(fastifyStatic, { root: clientRoot });
  }
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) {
      reply.code(404).send({ error: { code: 'not_found', message: 'API route not found.' } });
      return;
    }
    if (
      config.production &&
      ['GET', 'HEAD'].includes(request.method) &&
      request.headers.accept?.includes('text/html')
    ) {
      reply.sendFile('index.html');
      return;
    }
    reply.code(404).send({ error: { code: 'not_found', message: 'Not found.' } });
  });

  return app;
}
