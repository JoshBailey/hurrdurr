/// <reference lib="webworker" />

// Bump whenever the shell or this file changes: activating a new worker drops the previous
// cache, so no device keeps booting an old build from storage.
const CACHE = 'hurrdurr-shell-v10';
const CORE = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icons/favicon.ico',
  '/icons/favicon-16.png',
  '/icons/favicon-32.png',
  '/icons/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/badge-72.png',
];

const NOTIFICATION_ICON = '/icons/icon-192.png';
const NOTIFICATION_BADGE = '/icons/badge-72.png';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(CORE)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))),
      )
      .then(() => self.clients.claim()),
  );
});

/**
 * Normalises a push payload. The backend builds it, but a worker must never throw on a
 * message it cannot read: an exception here loses the notification entirely.
 */
function readNotice(data) {
  let payload = data;
  try {
    payload = typeof data === 'string' ? JSON.parse(data) : data;
  } catch {
    return undefined;
  }
  if (!payload || typeof payload !== 'object') return undefined;
  if (typeof payload.title !== 'string' || typeof payload.body !== 'string') return undefined;
  return {
    title: payload.title,
    body: payload.body,
    tag: typeof payload.tag === 'string' ? payload.tag : 'hurrdurr-session',
    sessionId: typeof payload.sessionId === 'string' ? payload.sessionId : '',
    requireInteraction: payload.requireInteraction === true,
  };
}

function notificationOptions(notice) {
  return {
    body: notice.body,
    tag: notice.tag,
    icon: NOTIFICATION_ICON,
    badge: NOTIFICATION_BADGE,
    data: { sessionId: notice.sessionId },
    requireInteraction: notice.requireInteraction,
  };
}

/**
 * Reports a push milestone so the backend can tell "the push service accepted it" from
 * "a phone woke up and displayed it". Never awaited without `waitUntil` and never allowed
 * to reject: diagnostics must not be able to break delivery.
 */
function reportPush(kind, detail) {
  return fetch('/api/push/events', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind,
      ...(detail ? { detail: String(detail).slice(0, 300) } : {}),
      at: new Date().toISOString(),
    }),
  }).catch(() => undefined);
}

/**
 * Shows a notice, or hands it to the focused window when there is one.
 *
 * The page owns one decision the worker cannot make: whether the user is already reading
 * the session that just finished. Only a page that is focused and running can answer, so
 * that path stays in the browser; everything else lands here, which is what makes a
 * backgrounded or closed app alert at all.
 */
async function presentPush(notice) {
  await reportPush('received');
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const focused = windows.find(
    (client) => client.focused && new URL(client.url).origin === self.location.origin,
  );
  if (focused) {
    focused.postMessage({ type: 'hurrdurr:push', notice });
    await reportPush('forwarded');
    return;
  }
  try {
    await self.registration.showNotification(notice.title, notificationOptions(notice));
    await reportPush('shown');
  } catch (error) {
    await reportPush('error', error && error.message ? error.message : error);
    throw error;
  }
}

self.addEventListener('push', (event) => {
  const notice = readNotice(event.data ? event.data.text() : undefined);
  if (!notice) {
    // A push with no readable payload is a subscription probe rather than an alert, but
    // it is still evidence that the device was woken.
    event.waitUntil(reportPush('error', 'unreadable payload'));
    return;
  }
  event.waitUntil(presentPush(notice));
});

/**
 * Browsers may rotate a subscription (common after a browser update or clearing site
 * data). Re-subscribing with the previous key keeps background alerts working without the
 * user having to notice and re-enable them.
 */
self.addEventListener('pushsubscriptionchange', (event) => {
  const key = event.oldSubscription?.options?.applicationServerKey;
  if (!key) return;
  event.waitUntil(
    (async () => {
      try {
        const subscription = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key,
        });
        await fetch('/api/push/subscriptions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(subscription.toJSON()),
        });
      } catch {
        // The old endpoint now answers 404/410, so the server prunes it instead of
        // delivering into the void; the page re-registers on its next load.
      }
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  const notification = event.notification;
  notification.close();
  const sessionId = notification.data?.sessionId;
  const url = new URL('/', self.location.origin);
  if (typeof sessionId === 'string' && sessionId) url.searchParams.set('session', sessionId);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const client = windows.find(
        (candidate) => new URL(candidate.url).origin === self.location.origin,
      );
      if (client) {
        await client.focus();
        // The page owns routing; asking it to open the session keeps drafts and the
        // current scroll position instead of reloading the whole application.
        if (typeof sessionId === 'string' && sessionId) {
          client.postMessage({ type: 'hurrdurr:open-session', sessionId });
        }
        return;
      }
      await self.clients.openWindow(url.toString());
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      // `no-store` keeps the browser's HTTP cache from answering a launch with an old
      // shell: the worker already owns the offline fallback, and a phone that was away
      // for days has to boot the build that is deployed now, not the one it last saw.
      fetch(request, { cache: 'no-store' })
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put('/index.html', copy));
          return response;
        })
        .catch(() => caches.match('/index.html')),
    );
    return;
  }

  if (['script', 'style', 'image', 'font'].includes(request.destination)) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ??
          fetch(request).then((response) => {
            const contentType = response.headers.get('Content-Type')?.toLowerCase() ?? '';
            if (response.ok && !contentType.startsWith('text/html')) {
              const copy = response.clone();
              caches.open(CACHE).then((cache) => cache.put(request, copy));
            }
            return response;
          }),
      ),
    );
  }
});
