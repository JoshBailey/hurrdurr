import { constants } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';

import { MAX_FILE_PATH_LENGTH } from '../shared/file-links';
import { assertCondition, ServiceError } from './errors';

export const MAX_SERVED_FILE_BYTES = 25 * 1024 * 1024;

/**
 * The response is a read-only view of one host file, so it carries its own
 * sandboxed policy instead of the application CSP. `sandbox` is ignored for
 * `<img>` subresources but neutralizes script if the URL is opened directly,
 * which is what makes serving a model-generated SVG safe.
 */
export const FILE_CONTENT_SECURITY_POLICY = "default-src 'none'; sandbox";

const TEXT_PLAIN = 'text/plain; charset=utf-8';
const BINARY = 'application/octet-stream';

/** Extensions that are readable as text but must never execute in our origin. */
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.c': TEXT_PLAIN,
  '.cjs': TEXT_PLAIN,
  '.conf': TEXT_PLAIN,
  '.cpp': TEXT_PLAIN,
  '.css': TEXT_PLAIN,
  '.csv': TEXT_PLAIN,
  '.diff': TEXT_PLAIN,
  '.go': TEXT_PLAIN,
  '.h': TEXT_PLAIN,
  '.hpp': TEXT_PLAIN,
  '.htm': TEXT_PLAIN,
  '.html': TEXT_PLAIN,
  '.ini': TEXT_PLAIN,
  '.java': TEXT_PLAIN,
  '.js': TEXT_PLAIN,
  '.json': TEXT_PLAIN,
  '.jsonl': TEXT_PLAIN,
  '.jsx': TEXT_PLAIN,
  '.kt': TEXT_PLAIN,
  '.log': TEXT_PLAIN,
  '.lua': TEXT_PLAIN,
  '.md': TEXT_PLAIN,
  '.mjs': TEXT_PLAIN,
  '.patch': TEXT_PLAIN,
  '.php': TEXT_PLAIN,
  '.py': TEXT_PLAIN,
  '.rb': TEXT_PLAIN,
  '.rs': TEXT_PLAIN,
  '.scss': TEXT_PLAIN,
  '.sh': TEXT_PLAIN,
  '.sql': TEXT_PLAIN,
  '.swift': TEXT_PLAIN,
  '.toml': TEXT_PLAIN,
  '.ts': TEXT_PLAIN,
  '.tsx': TEXT_PLAIN,
  '.txt': TEXT_PLAIN,
  '.xml': TEXT_PLAIN,
  '.yaml': TEXT_PLAIN,
  '.yml': TEXT_PLAIN,
};

export interface ServedFile {
  path: string;
  data: Buffer;
  contentType: string;
  disposition: 'inline' | 'attachment';
}

function invalidPath(message: string): ServiceError {
  return new ServiceError(400, 'invalid_path', message);
}

function fileNotFound(message = 'File not found.'): ServiceError {
  return new ServiceError(404, 'file_not_found', message);
}

/** True when `candidate` equals or lives beneath `root` (no prefix confusion). */
function insideRoot(candidate: string, root: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function hasGitSegment(path: string): boolean {
  return path.split(sep).includes('.git');
}

function contentTypeFor(path: string): string {
  return CONTENT_TYPES[extname(path).toLowerCase()] ?? BINARY;
}

/**
 * Read-only access to host files referenced by model output.
 *
 * Only canonical paths inside an explicit allowlist of roots are served. Roots
 * are canonicalized lazily and only successful results are cached, because
 * `HURRDURR_STATE_DIR` and its worktree/attachment directories are created on
 * demand and may not exist when the service starts.
 */
export class LocalFileService {
  private readonly canonicalRoots = new Map<string, string>();

  constructor(private readonly roots: readonly string[]) {}

  private async rootPaths(): Promise<string[]> {
    const paths: string[] = [];
    for (const root of this.roots) {
      const cached = this.canonicalRoots.get(root);
      if (cached) {
        paths.push(cached);
        continue;
      }
      const canonical = await realpath(root).catch(() => undefined);
      if (canonical) {
        this.canonicalRoots.set(root, canonical);
        paths.push(canonical);
      }
    }
    return paths;
  }

  private async assertInsideRoots(candidate: string, message: string): Promise<void> {
    const roots = await this.rootPaths();
    assertCondition(
      roots.some((root) => insideRoot(candidate, root)),
      403,
      'path_outside_roots',
      message,
    );
  }

  async read(path: string, cwd?: string): Promise<ServedFile> {
    if (!path || path.length > MAX_FILE_PATH_LENGTH) {
      throw invalidPath('Path is empty or too long.');
    }

    let target = path;
    if (!isAbsolute(path)) {
      const base = cwd?.trim();
      if (!base) throw invalidPath('A relative path needs a working directory.');
      if (!isAbsolute(base) || base.length > MAX_FILE_PATH_LENGTH) {
        throw invalidPath('The working directory must be an absolute path.');
      }
      const canonicalBase = await realpath(base).catch(() => {
        throw fileNotFound('Working directory not found.');
      });
      await this.assertInsideRoots(
        canonicalBase,
        'The working directory is outside the shared file roots.',
      );
      target = resolve(canonicalBase, path);
    }

    const canonical = await realpath(target).catch(() => {
      throw fileNotFound();
    });
    await this.assertInsideRoots(canonical, 'The file is outside the shared file roots.');
    assertCondition(
      !hasGitSegment(canonical),
      403,
      'path_denied',
      'Repository metadata is not served.',
    );

    // `open` on a FIFO blocks until a writer appears, so the type check must come
    // first; `/tmp` is an allowed root by default. The handle is still re-checked
    // below so a swap between the two calls cannot turn a file into something else.
    const entry = await stat(canonical).catch(() => {
      throw fileNotFound();
    });
    assertCondition(entry.isFile(), 404, 'file_not_found', 'Not a regular file.');
    assertCondition(
      entry.size <= MAX_SERVED_FILE_BYTES,
      413,
      'file_too_large',
      'File is too large to open.',
    );

    // O_NONBLOCK is a no-op for regular files but keeps `open` from blocking if a
    // local process swaps a FIFO in after the check above; `fstat` then rejects it.
    const handle = await open(canonical, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => {
      throw fileNotFound();
    });
    try {
      const info = await handle.stat();
      assertCondition(info.isFile(), 404, 'file_not_found', 'Not a regular file.');
      assertCondition(
        info.size <= MAX_SERVED_FILE_BYTES,
        413,
        'file_too_large',
        'File is too large to open.',
      );
      const data = await handle.readFile();
      assertCondition(
        data.byteLength <= MAX_SERVED_FILE_BYTES,
        413,
        'file_too_large',
        'File is too large to open.',
      );
      const contentType = contentTypeFor(canonical);
      const inline = contentType.startsWith('image/') || contentType === TEXT_PLAIN;
      return {
        path: canonical,
        data,
        contentType,
        disposition: inline ? 'inline' : 'attachment',
      };
    } finally {
      await handle.close().catch(() => undefined);
    }
  }
}
