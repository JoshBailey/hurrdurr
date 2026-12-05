/**
 * Browser-side Web Push plumbing.
 *
 * Delivery itself happens in the service worker; the page only owns the subscription
 * lifecycle. `navigator.serviceWorker.ready` never settles when no worker is registered
 * (for example under `vite dev`), so callers get `undefined` instead of hanging forever.
 */
export interface BrowserPushSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** VAPID public keys travel base64url-encoded; the Push API wants raw bytes. */
export function decodeApplicationServerKey(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function toRecord(subscription: PushSubscription): BrowserPushSubscription | undefined {
  const json = subscription.toJSON();
  const keys = json.keys;
  if (!json.endpoint || !keys?.p256dh || !keys.auth) return undefined;
  return { endpoint: json.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

async function pushManager(): Promise<PushManager | undefined> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return undefined;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    return registration?.pushManager;
  } catch {
    return undefined;
  }
}

export async function activePushSubscription(): Promise<PushSubscription | undefined> {
  const manager = await pushManager();
  if (!manager) return undefined;
  try {
    return (await manager.getSubscription()) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Returns the current subscription, creating one when the device has none. Permission
 * must already be granted; browsers reject `subscribe` during a background repair.
 */
export async function ensurePushSubscription(
  applicationServerKey: string,
): Promise<BrowserPushSubscription | undefined> {
  const manager = await pushManager();
  if (!manager) return undefined;
  const existing = await manager.getSubscription().catch(() => null);
  if (existing) return toRecord(existing);
  const created = await manager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: decodeApplicationServerKey(applicationServerKey),
  });
  return toRecord(created);
}

/** Removes the local subscription and reports its endpoint so the server can forget it. */
export async function dropPushSubscription(): Promise<string | undefined> {
  const subscription = await activePushSubscription();
  if (!subscription) return undefined;
  const endpoint = subscription.endpoint;
  await subscription.unsubscribe().catch(() => undefined);
  return endpoint;
}
