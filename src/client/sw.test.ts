import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

import { describe, expect, it, vi } from 'vitest';

/**
 * `public/sw.js` is shipped verbatim (not bundled), so it is loaded and executed as-is in
 * a VM context with stubbed worker globals. AGENTS.md requires that no `/api/` URL ever
 * enters Cache Storage; that rule is only enforced here, so it needs a real test rather
 * than a by-eye check.
 */
const ORIGIN = 'http://localhost:8787';

interface ServiceWorkerHarness {
  /** The cache name the shipped worker uses, read from `public/sw.js` so a bump needs no test edit. */
  cacheName: string;
  listeners: Record<string, (event: unknown) => void>;
  cache: {
    addAll: ReturnType<typeof vi.fn>;
    put: ReturnType<typeof vi.fn>;
    match: ReturnType<typeof vi.fn>;
  };
  caches: {
    open: ReturnType<typeof vi.fn>;
    match: ReturnType<typeof vi.fn>;
    keys: ReturnType<typeof vi.fn>;
    delete: ReturnType<typeof vi.fn>;
  };
  fetch: ReturnType<typeof vi.fn>;
  skipWaiting: ReturnType<typeof vi.fn>;
  claim: ReturnType<typeof vi.fn>;
  matchAll: ReturnType<typeof vi.fn>;
  openWindow: ReturnType<typeof vi.fn>;
  showNotification: ReturnType<typeof vi.fn>;
  pushManager: { subscribe: ReturnType<typeof vi.fn> };
}

async function loadServiceWorker(
  options: { cached?: Response; network?: Response | (() => Promise<Response>) } = {},
): Promise<ServiceWorkerHarness> {
  const source = await readFile(new URL('../../public/sw.js', import.meta.url), 'utf8');
  const cacheName = /const CACHE = '(?<name>[^']+)';/.exec(source)?.groups?.name ?? '';
  const listeners: Record<string, (event: unknown) => void> = {};
  const cache = {
    addAll: vi.fn().mockResolvedValue(undefined),
    put: vi.fn().mockResolvedValue(undefined),
    match: vi.fn().mockResolvedValue(options.cached),
  };
  const caches = {
    open: vi.fn().mockResolvedValue(cache),
    match: vi.fn().mockResolvedValue(options.cached),
    keys: vi.fn().mockResolvedValue([cacheName, 'hurrdurr-shell-v12']),
    delete: vi.fn().mockResolvedValue(true),
  };
  const fetch = vi.fn(async () => {
    if (typeof options.network === 'function') return options.network();
    return options.network ?? new Response('ok', { status: 200 });
  });
  const skipWaiting = vi.fn();
  const claim = vi.fn().mockResolvedValue(undefined);
  const matchAll = vi.fn().mockResolvedValue([]);
  const openWindow = vi.fn().mockResolvedValue(undefined);
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const subscribe = vi.fn().mockResolvedValue({
    toJSON: () => ({ endpoint: 'https://push.example/rotated', keys: {} }),
  });
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      listeners[type] = handler;
    },
    skipWaiting,
    registration: { showNotification, pushManager: { subscribe } },
    clients: { claim, matchAll, openWindow },
  };

  vm.runInNewContext(source, {
    self,
    caches,
    fetch,
    URL,
    Response,
    Promise,
    console,
    setTimeout,
    clearTimeout,
  });
  return {
    cacheName,
    listeners,
    cache,
    caches,
    fetch,
    skipWaiting,
    claim,
    matchAll,
    openWindow,
    showNotification,
    pushManager: { subscribe },
  };
}

function request(overrides: Partial<Record<'url' | 'method' | 'mode' | 'destination', string>>) {
  return {
    url: `${ORIGIN}/index.html`,
    method: 'GET',
    mode: 'cors',
    destination: '',
    ...overrides,
  };
}

function fetchEvent(req: ReturnType<typeof request>) {
  return { request: req, respondWith: vi.fn(), waitUntil: vi.fn() };
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function notificationClick(sessionId?: string) {
  return {
    notification: { close: vi.fn(), data: sessionId ? { sessionId } : undefined },
    waitUntil: vi.fn(),
  };
}

interface WorkerClient {
  url: string;
  focused: boolean;
  focus: ReturnType<typeof vi.fn>;
  postMessage: ReturnType<typeof vi.fn>;
}

function workerClient(url: string, focused = false): WorkerClient {
  return { url, focused, focus: vi.fn().mockResolvedValue(undefined), postMessage: vi.fn() };
}

function pushEvent(payload?: unknown) {
  return {
    data: payload === undefined ? null : { text: () => JSON.stringify(payload) },
    waitUntil: vi.fn(),
  };
}

function sessionPush(sessionId: string) {
  return {
    type: 'session-status',
    sessionId,
    title: 'Alpha',
    body: 'Needs your input before it can continue.',
    tag: `hurrdurr-session-${sessionId}`,
    requireInteraction: true,
  };
}

describe('service worker cache rules', () => {
  it('never handles API requests from Cache Storage', async () => {
    const worker = await loadServiceWorker();
    const event = fetchEvent(request({ url: `${ORIGIN}/api/bootstrap` }));

    worker.listeners.fetch!(event);

    expect(event.respondWith).not.toHaveBeenCalled();
    expect(worker.caches.open).not.toHaveBeenCalled();
  });

  it('ignores non-GET and cross-origin requests', async () => {
    const worker = await loadServiceWorker();

    const post = fetchEvent(request({ url: `${ORIGIN}/index.html`, method: 'POST' }));
    worker.listeners.fetch!(post);
    expect(post.respondWith).not.toHaveBeenCalled();

    const crossOrigin = fetchEvent(
      request({ url: 'http://example.com/app.js', destination: 'script' }),
    );
    worker.listeners.fetch!(crossOrigin);
    expect(crossOrigin.respondWith).not.toHaveBeenCalled();
  });

  it('caches a successful static asset but never an HTML response', async () => {
    const script = await loadServiceWorker({
      network: new Response('js', {
        status: 200,
        headers: { 'Content-Type': 'application/javascript' },
      }),
    });
    const scriptEvent = fetchEvent(
      request({ url: `${ORIGIN}/assets/index-abc.js`, destination: 'script' }),
    );
    script.listeners.fetch!(scriptEvent);
    await scriptEvent.respondWith.mock.calls[0]?.[0];
    await flush();
    expect(script.cache.put).toHaveBeenCalledTimes(1);
    expect(script.cache.put.mock.calls[0]?.[0]).toMatchObject({
      url: `${ORIGIN}/assets/index-abc.js`,
    });

    const html = await loadServiceWorker({
      network: new Response('<html></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    });
    const htmlEvent = fetchEvent(
      request({ url: `${ORIGIN}/assets/fallback.js`, destination: 'script' }),
    );
    html.listeners.fetch!(htmlEvent);
    await htmlEvent.respondWith.mock.calls[0]?.[0];
    await flush();
    expect(html.cache.put).not.toHaveBeenCalled();
  });

  it('serves a cached asset without touching the network', async () => {
    const cached = new Response('cached', { status: 200 });
    const worker = await loadServiceWorker({ cached });
    const event = fetchEvent(request({ url: `${ORIGIN}/assets/app.css`, destination: 'style' }));

    worker.listeners.fetch!(event);

    await expect(event.respondWith.mock.calls[0]?.[0]).resolves.toBe(cached);
    expect(worker.fetch).not.toHaveBeenCalled();
  });

  it('refreshes the navigation shell and falls back to it offline', async () => {
    const shell = new Response('<html>shell</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });
    const online = await loadServiceWorker({ network: shell });
    const onlineEvent = fetchEvent(request({ url: `${ORIGIN}/session/1`, mode: 'navigate' }));

    online.listeners.fetch!(onlineEvent);
    await expect(onlineEvent.respondWith.mock.calls[0]?.[0]).resolves.toBe(shell);
    await flush();
    expect(online.cache.put.mock.calls[0]?.[0]).toBe('/index.html');
    // A launch must never be answered by the HTTP cache: an installed app that was away
    // for days has to boot the shell that is deployed now.
    expect(online.fetch).toHaveBeenCalledWith(onlineEvent.request, { cache: 'no-store' });

    const offline = await loadServiceWorker({
      cached: shell,
      network: () => Promise.reject(new Error('offline')),
    });
    const offlineEvent = fetchEvent(request({ url: `${ORIGIN}/session/1`, mode: 'navigate' }));
    offline.listeners.fetch!(offlineEvent);

    await expect(offlineEvent.respondWith.mock.calls[0]?.[0]).resolves.toBe(shell);
  });

  it('precaches only the application shell', async () => {
    const worker = await loadServiceWorker();
    const event = { waitUntil: vi.fn() };

    worker.listeners.install!(event);
    await event.waitUntil.mock.calls[0]?.[0];

    const precached = worker.cache.addAll.mock.calls[0]?.[0] as string[];
    expect(precached).toContain('/index.html');
    expect(precached.some((entry) => entry.startsWith('/api/'))).toBe(false);
    expect(worker.skipWaiting).toHaveBeenCalled();
  });

  it('drops stale caches on activation and claims clients', async () => {
    const worker = await loadServiceWorker();
    const event = { waitUntil: vi.fn() };
    worker.listeners.activate!(event);
    await event.waitUntil.mock.calls[0]?.[0];

    expect(worker.claim).toHaveBeenCalled();
    expect(worker.caches.delete).toHaveBeenCalledWith('hurrdurr-shell-v12');
    expect(worker.caches.delete).not.toHaveBeenCalledWith(worker.cacheName);
  });
});

describe('service worker push delivery', () => {
  it('shows an operating-system notification when no window is focused', async () => {
    const worker = await loadServiceWorker();
    worker.matchAll.mockResolvedValue([workerClient(`${ORIGIN}/`, false)]);
    const event = pushEvent(sessionPush('live:t99'));

    worker.listeners.push!(event);
    await event.waitUntil.mock.calls[0]?.[0];

    expect(worker.showNotification).toHaveBeenCalledWith(
      'Alpha',
      expect.objectContaining({
        body: 'Needs your input before it can continue.',
        tag: 'hurrdurr-session-live:t99',
        badge: '/icons/badge-72.png',
        data: { sessionId: 'live:t99' },
        requireInteraction: true,
      }),
    );
  });

  it('reports the milestones it reached so a device can be diagnosed', async () => {
    const worker = await loadServiceWorker();
    const event = pushEvent(sessionPush('live:t99'));

    worker.listeners.push!(event);
    await event.waitUntil.mock.calls[0]?.[0];

    const reports = worker.fetch.mock.calls.map(
      ([url, init]) => JSON.parse((init as RequestInit).body as string).kind,
    );
    expect(reports).toEqual(['received', 'shown']);
  });

  it('hands a focused window the notice instead of alerting over it', async () => {
    const worker = await loadServiceWorker();
    const client = workerClient(`${ORIGIN}/?session=live%3At1`, true);
    worker.matchAll.mockResolvedValue([client]);
    const event = pushEvent(sessionPush('live:t99'));

    worker.listeners.push!(event);
    await event.waitUntil.mock.calls[0]?.[0];

    expect(client.postMessage).toHaveBeenCalledWith({
      type: 'hurrdurr:push',
      notice: expect.objectContaining({ sessionId: 'live:t99' }),
    });
    expect(worker.showNotification).not.toHaveBeenCalled();
  });

  it('ignores a focused window from another origin', async () => {
    const worker = await loadServiceWorker();
    worker.matchAll.mockResolvedValue([workerClient('https://example.com/', true)]);
    const event = pushEvent(sessionPush('live:t99'));

    worker.listeners.push!(event);
    await event.waitUntil.mock.calls[0]?.[0];

    expect(worker.showNotification).toHaveBeenCalledTimes(1);
  });

  it('never throws on an unreadable payload', async () => {
    const worker = await loadServiceWorker();
    const event = {
      data: { text: () => 'not json' },
      waitUntil: vi.fn(),
    };

    expect(() => worker.listeners.push!(event)).not.toThrow();
    expect(worker.showNotification).not.toHaveBeenCalled();
  });

  it('re-subscribes and re-registers after the browser rotates a subscription', async () => {
    const worker = await loadServiceWorker();
    const event = {
      oldSubscription: { options: { applicationServerKey: 'previous-key' } },
      waitUntil: vi.fn(),
    };

    worker.listeners.pushsubscriptionchange!(event);
    await event.waitUntil.mock.calls[0]?.[0];

    expect(worker.pushManager.subscribe).toHaveBeenCalledWith({
      userVisibleOnly: true,
      applicationServerKey: 'previous-key',
    });
    expect(worker.fetch).toHaveBeenCalledWith(
      '/api/push/subscriptions',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});

describe('service worker notification clicks', () => {
  it('focuses an open window and asks it to show the session', async () => {
    const worker = await loadServiceWorker();
    const client = workerClient(`${ORIGIN}/?session=live%3Aold`);
    worker.matchAll.mockResolvedValue([client]);
    const event = notificationClick('live:t99');

    worker.listeners.notificationclick!(event);
    await event.waitUntil.mock.calls[0]?.[0];

    expect(event.notification.close).toHaveBeenCalled();
    expect(client.focus).toHaveBeenCalled();
    expect(client.postMessage).toHaveBeenCalledWith({
      type: 'hurrdurr:open-session',
      sessionId: 'live:t99',
    });
    expect(worker.openWindow).not.toHaveBeenCalled();
  });

  it('opens the deep link when no Hurrdurr window is running', async () => {
    const worker = await loadServiceWorker();
    const event = notificationClick('live:t99');

    worker.listeners.notificationclick!(event);
    await event.waitUntil.mock.calls[0]?.[0];

    expect(worker.openWindow).toHaveBeenCalledWith(`${ORIGIN}/?session=live%3At99`);
  });

  it('ignores windows from another origin and opens the app shell instead', async () => {
    const worker = await loadServiceWorker();
    worker.matchAll.mockResolvedValue([workerClient('https://example.com/hurrdurr')]);
    const event = notificationClick('live:t99');

    worker.listeners.notificationclick!(event);
    await event.waitUntil.mock.calls[0]?.[0];

    expect(worker.openWindow).toHaveBeenCalledWith(`${ORIGIN}/?session=live%3At99`);
  });

  it('opens the plain shell when the notice carries no session', async () => {
    const worker = await loadServiceWorker();
    const client = workerClient(`${ORIGIN}/`);
    worker.matchAll.mockResolvedValue([client]);
    const event = notificationClick();

    worker.listeners.notificationclick!(event);
    await event.waitUntil.mock.calls[0]?.[0];

    expect(client.focus).toHaveBeenCalled();
    expect(client.postMessage).not.toHaveBeenCalled();
    expect(worker.openWindow).not.toHaveBeenCalled();
  });
});
