import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SessionNotice } from '../shared/notifications';
import { PushService, type PushSendOptions, type PushSubscriptionRecord } from './push-service';

const SUBJECT = 'mailto:tests@example.invalid';
const notice: SessionNotice = {
  sessionId: 'live:t1',
  title: 'Alpha',
  body: 'Finished this turn.',
  tag: 'hurrdurr-session-live:t1',
  requireInteraction: false,
};

function subscription(endpoint: string) {
  return { endpoint, keys: { p256dh: 'p256dh-value', auth: 'auth-value' } };
}

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'hurrdurr-push-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('PushService', () => {
  it('generates VAPID keys once and keeps the state file owner-only', async () => {
    const service = await PushService.open(root, SUBJECT);
    const file = join(root, 'push', 'state.json');

    expect(service.publicKey).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect((await stat(file)).mode & 0o777).toBe(0o600);

    const reopened = await PushService.open(root, SUBJECT);
    expect(reopened.publicKey).toBe(service.publicKey);
  });

  it('keeps the VAPID private key out of the public key getter', async () => {
    const service = await PushService.open(root, SUBJECT);
    const stored = JSON.parse(await readFile(join(root, 'push', 'state.json'), 'utf8')) as {
      vapid: { publicKey: string; privateKey: string };
    };

    expect(stored.vapid.privateKey).toBeTruthy();
    expect(service.publicKey).toBe(stored.vapid.publicKey);
    expect(service.publicKey).not.toContain(stored.vapid.privateKey);
  });

  it('replaces a re-registered endpoint instead of duplicating the device', async () => {
    const service = await PushService.open(root, SUBJECT);
    const first = await service.addSubscription(subscription('https://push.example/one'));
    const second = await service.addSubscription({
      endpoint: 'https://push.example/one',
      keys: { p256dh: 'rotated', auth: 'rotated-auth' },
    });

    expect(second.id).toBe(first.id);
    expect(service.subscriptions()).toHaveLength(1);
    expect(service.subscriptions()[0]?.keys.p256dh).toBe('rotated');
  });

  it('forgets a device by endpoint', async () => {
    const service = await PushService.open(root, SUBJECT);
    await service.addSubscription(subscription('https://push.example/one'));

    expect(await service.removeSubscription('https://push.example/one')).toBe(true);
    expect(await service.removeSubscription('https://push.example/one')).toBe(false);
    expect(service.hasSubscriptions()).toBe(false);
  });

  it('sends a high-urgency, expiring message to every device', async () => {
    const sent: {
      subscription: PushSubscriptionRecord;
      payload: string;
      options: PushSendOptions;
    }[] = [];
    const service = await PushService.open(root, SUBJECT, {
      send: async (target, payload, options) => {
        sent.push({ subscription: target, payload, options });
      },
    });
    await service.addSubscription(subscription('https://push.example/one'));
    await service.addSubscription(subscription('https://push.example/two'));

    await expect(service.send(notice)).resolves.toEqual({
      delivered: 2,
      pruned: 0,
      failed: 0,
    });

    // High urgency is what keeps Android from deferring the alert until Doze ends.
    expect(sent[0]?.options).toMatchObject({ urgency: 'high', TTL: 600 });
    expect(JSON.parse(sent[0]!.payload)).toMatchObject({
      type: 'session-status',
      sessionId: 'live:t1',
      title: 'Alpha',
    });
  });

  it('prunes endpoints the push service reports as gone', async () => {
    const gone = Object.assign(new Error('gone'), { statusCode: 410 });
    const service = await PushService.open(root, SUBJECT, {
      send: async (target) => {
        if (target.endpoint.endsWith('/gone')) throw gone;
      },
    });
    await service.addSubscription(subscription('https://push.example/alive'));
    await service.addSubscription(subscription('https://push.example/gone'));

    await expect(service.send(notice)).resolves.toEqual({
      delivered: 1,
      pruned: 1,
      failed: 0,
    });
    expect(service.subscriptions().map((item) => item.endpoint)).toEqual([
      'https://push.example/alive',
    ]);
  });

  it('counts a transient failure without forgetting the device', async () => {
    const service = await PushService.open(root, SUBJECT, {
      send: async () => {
        throw Object.assign(new Error('service unavailable'), { statusCode: 503 });
      },
    });
    await service.addSubscription(subscription('https://push.example/one'));

    await expect(service.send(notice)).resolves.toEqual({
      delivered: 0,
      pruned: 0,
      failed: 1,
    });
    expect(service.hasSubscriptions()).toBe(true);
  });

  it('starts fresh from a corrupt state file instead of refusing to boot', async () => {
    await PushService.open(root, SUBJECT);
    await writeFile(join(root, 'push', 'state.json'), 'not json');
    const warning = vi.fn();

    const recovered = await PushService.open(root, SUBJECT, { warning });

    expect(warning).toHaveBeenCalledTimes(1);
    expect(recovered.hasSubscriptions()).toBe(false);
    expect(recovered.publicKey).toMatch(/^[A-Za-z0-9_-]{40,}$/);
  });
});
