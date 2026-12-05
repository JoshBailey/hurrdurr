import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import * as webpush from 'web-push';

import type { SessionNotice, SessionPushPayload } from '../shared/notifications';

/** Push messages are meaningless once the user has read the transcript, so expire them. */
const PUSH_TTL_SECONDS = 600;

export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushSubscriptionRecord extends PushSubscriptionInput {
  id: string;
  createdAt: string;
}

export interface VapidKeyPair {
  publicKey: string;
  privateKey: string;
}

export interface PushSendOptions {
  TTL: number;
  urgency: 'high';
  timeout: number;
}

/**
 * Sends one encrypted message to a push service. Injected so tests never touch the
 * network while still exercising the real pruning and accounting rules.
 */
export type PushSender = (
  subscription: PushSubscriptionRecord,
  payload: string,
  options: PushSendOptions,
) => Promise<unknown>;

export interface PushSendResult {
  delivered: number;
  pruned: number;
  failed: number;
}

interface StoredState {
  vapid: VapidKeyPair;
  subscriptions: PushSubscriptionRecord[];
}

export interface PushServiceOptions {
  send?: PushSender;
  /** Called when a corrupt state file is replaced; the owner decides how to report it. */
  warning?: (message: string) => void;
  now?: () => Date;
}

function defaultSender(subject: string, vapid: VapidKeyPair): PushSender {
  return (subscription, payload, options) =>
    webpush.sendNotification(
      { endpoint: subscription.endpoint, keys: subscription.keys },
      payload,
      {
        vapidDetails: { subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
        ...options,
      },
    );
}

function isPushStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return undefined;
  const statusCode = (error as { statusCode?: unknown }).statusCode;
  return typeof statusCode === 'number' ? statusCode : undefined;
}

/**
 * VAPID keys and push subscriptions for the Hurrdurr install.
 *
 * A subscription endpoint is a capability URL: anyone holding it and the VAPID private
 * key can deliver messages, so both live in an owner-only file beneath the state
 * directory and never in the repository or an API response. Losing that file only means
 * devices re-register, so a corrupt state file starts fresh instead of blocking startup.
 */
export class PushService {
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly file: string,
    private readonly subject: string,
    private readonly options: PushServiceOptions,
    private state: StoredState,
  ) {}

  static async open(
    stateDir: string,
    subject: string,
    options: PushServiceOptions = {},
  ): Promise<PushService> {
    const dir = resolve(stateDir);
    const file = join(dir, 'push', 'state.json');
    await mkdir(join(dir, 'push'), { recursive: true, mode: 0o700 });

    let state: StoredState | undefined;
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<StoredState>;
      if (
        parsed.vapid?.publicKey &&
        parsed.vapid.privateKey &&
        Array.isArray(parsed.subscriptions)
      ) {
        state = { vapid: parsed.vapid, subscriptions: parsed.subscriptions };
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        options.warning?.(
          `Push state at ${file} could not be read; VAPID keys were regenerated and devices must re-register.`,
        );
      }
    }

    const service = new PushService(
      file,
      subject,
      options,
      state ?? { vapid: webpush.generateVAPIDKeys(), subscriptions: [] },
    );
    if (state === undefined) await service.persist();
    return service;
  }

  get publicKey(): string {
    return this.state.vapid.publicKey;
  }

  hasSubscriptions(): boolean {
    return this.state.subscriptions.length > 0;
  }

  subscriptions(): readonly PushSubscriptionRecord[] {
    return this.state.subscriptions;
  }

  /**
   * Registers a device. Re-registering the same endpoint replaces the stored keys instead
   * of adding a duplicate, so a browser that rotates its subscription stays a single row.
   */
  async addSubscription(input: PushSubscriptionInput): Promise<PushSubscriptionRecord> {
    const existing = this.state.subscriptions.find((item) => item.endpoint === input.endpoint);
    const record: PushSubscriptionRecord = {
      id: existing?.id ?? randomUUID(),
      endpoint: input.endpoint,
      keys: input.keys,
      createdAt: existing?.createdAt ?? (this.options.now?.() ?? new Date()).toISOString(),
    };
    this.state.subscriptions = [
      ...this.state.subscriptions.filter((item) => item !== existing),
      record,
    ];
    await this.persist();
    return record;
  }

  async removeSubscription(endpoint: string): Promise<boolean> {
    const remaining = this.state.subscriptions.filter((item) => item.endpoint !== endpoint);
    const removed = remaining.length !== this.state.subscriptions.length;
    if (!removed) return false;
    this.state.subscriptions = remaining;
    await this.persist();
    return true;
  }

  /**
   * Sends one notice to every registered device. `urgency: high` is what keeps a
   * finished turn out of Android's Doze deferral queue, and a 404/410 answer means the
   * browser dropped the subscription, so that row is pruned rather than retried forever.
   */
  async send(notice: SessionNotice): Promise<PushSendResult> {
    const payload: SessionPushPayload = { type: 'session-status', ...notice };
    const body = JSON.stringify(payload);
    const options: PushSendOptions = {
      TTL: PUSH_TTL_SECONDS,
      urgency: 'high',
      timeout: 10_000,
    };
    const send = this.options.send ?? defaultSender(this.subject, this.state.vapid);
    const expired: PushSubscriptionRecord[] = [];
    let delivered = 0;
    let failed = 0;

    await Promise.all(
      this.state.subscriptions.map(async (subscription) => {
        try {
          await send(subscription, body, options);
          delivered += 1;
        } catch (error) {
          const status = isPushStatus(error);
          if (status === 404 || status === 410) {
            expired.push(subscription);
            return;
          }
          failed += 1;
        }
      }),
    );

    if (expired.length > 0) {
      this.state.subscriptions = this.state.subscriptions.filter((item) => !expired.includes(item));
      await this.persist();
    }
    return { delivered, pruned: expired.length, failed };
  }

  private persist(): Promise<void> {
    // Serialise writes so two rapid registrations cannot race the rename below.
    const write = this.queue.then(async () => {
      const temporary = `${this.file}.${randomUUID()}.tmp`;
      await writeFile(temporary, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 });
      await chmod(temporary, 0o600);
      await rename(temporary, this.file);
    });
    // A failed write must not wedge the queue: the caller sees the error and the next
    // registration still persists the state it is accumulating.
    this.queue = write.catch(() => undefined);
    return write;
  }
}
