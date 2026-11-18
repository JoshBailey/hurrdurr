/**
 * Link resolution shared by the browser renderer and the file endpoint.
 *
 * Model output routinely links to host paths such as `/tmp/screenshot.png` or
 * `docs/screenshots/session-list.png`. Those targets are unreachable from the
 * browser, so every link is classified here before it becomes a DOM attribute:
 * remote URLs stay untouched, local paths are routed through `/api/files`, and
 * anything that cannot be served degrades to a non-interactive path chip.
 */

export const FILE_ENDPOINT = '/api/files';
export const MAX_FILE_PATH_LENGTH = 4096;

/** Remote, anchor, and inline-image links that need no server round trip. */
export type ExternalFileLink = { kind: 'external'; href: string };

/** A host path that the file endpoint can serve. */
export type LocalFileLink = { kind: 'local'; href: string; path: string; label: string };

/** A target that cannot be served; render a chip instead of a dead anchor. */
export type UnresolvableFileLink = { kind: 'unresolvable'; path: string; label: string };

export type FileLink = ExternalFileLink | LocalFileLink | UnresolvableFileLink;

const EXTERNAL_SCHEME = /^(?:https?|ircs?|xmpp|mailto):/i;
const ANY_SCHEME = /^([A-Za-z][A-Za-z0-9+.-]*):/;
const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,[A-Za-z0-9+/]+=*$/i;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const HOME_PREFIX = /^~(?:\/|$)/;

/** Splits a markdown link target into its path part, dropping fragment and query. */
function pathPart(raw: string): string {
  const cut = raw.search(/[?#]/);
  const path = cut === -1 ? raw : raw.slice(0, cut);
  if (!path.includes('%')) return path;
  try {
    return decodeURIComponent(path);
  } catch {
    // A literal `%` that is not valid percent-encoding stays as written.
    return path;
  }
}

/** Returns a display label for a path without depending on a DOM or Node path API. */
export function fileLabel(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  const name = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  return name || trimmed || 'file';
}

function localLink(path: string, cwd?: string): FileLink {
  // Directory paths are not served, so they degrade to a chip like a missing file.
  if (!path || path.endsWith('/') || path.length > MAX_FILE_PATH_LENGTH) {
    return { kind: 'unresolvable', path, label: fileLabel(path) };
  }
  if (CONTROL_CHARACTERS.test(path)) {
    return { kind: 'unresolvable', path, label: fileLabel(path) };
  }
  const base = cwd?.trim();
  if (!path.startsWith('/')) {
    if (!base) return { kind: 'unresolvable', path, label: fileLabel(path) };
    if (
      !base.startsWith('/') ||
      CONTROL_CHARACTERS.test(base) ||
      base.length > MAX_FILE_PATH_LENGTH
    ) {
      return { kind: 'unresolvable', path, label: fileLabel(path) };
    }
    return {
      kind: 'local',
      href: `${FILE_ENDPOINT}?path=${encodeURIComponent(path)}&cwd=${encodeURIComponent(base)}`,
      path,
      label: fileLabel(path),
    };
  }
  return {
    kind: 'local',
    href: `${FILE_ENDPOINT}?path=${encodeURIComponent(path)}`,
    path,
    label: fileLabel(path),
  };
}

/** Converts a `file:` URL into an absolute path, or `undefined` for other hosts. */
function fileUrlPath(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'file:') return undefined;
    if (url.hostname && url.hostname.toLowerCase() !== 'localhost') return undefined;
    return pathPart(url.pathname);
  } catch {
    const rest = raw.replace(/^file:/i, '').replace(/^\/\//, '');
    const withoutHost = rest.replace(/^localhost\//i, '');
    return withoutHost.startsWith('/') ? pathPart(withoutHost) : undefined;
  }
}

/**
 * Classifies a markdown link or image target.
 *
 * `cwd` is the session working directory used to resolve relative paths; when it
 * is missing or empty, relative targets become unresolvable chips instead of
 * links that would resolve against the browser route. An empty target is a
 * caller concern (plain text, no image), so it reports `unresolvable` too.
 */
export function resolveFileLink(rawHref: string, cwd?: string): FileLink {
  const raw = rawHref.trim();
  if (!raw) return { kind: 'unresolvable', path: '', label: 'file' };

  // Anchors and protocol-relative URLs stay browser-owned. The `//` check must
  // run before the absolute-path check so `//cdn.example/x.png` is not a host path.
  if (raw.startsWith('#') || raw.startsWith('//')) return { kind: 'external', href: raw };
  if (EXTERNAL_SCHEME.test(raw)) return { kind: 'external', href: raw };
  if (/^data:/i.test(raw)) {
    return DATA_IMAGE.test(raw)
      ? { kind: 'external', href: raw }
      : { kind: 'unresolvable', path: '', label: 'inline data' };
  }

  const scheme = ANY_SCHEME.exec(raw)?.[1]?.toLowerCase();
  if (scheme === 'file') {
    const path = fileUrlPath(raw);
    if (!path) return { kind: 'unresolvable', path: raw, label: fileLabel(raw) };
    return localLink(path);
  }
  if (scheme) return { kind: 'unresolvable', path: raw, label: fileLabel(raw) };

  if (HOME_PREFIX.test(raw)) return { kind: 'unresolvable', path: raw, label: fileLabel(raw) };
  return localLink(pathPart(raw), cwd);
}
