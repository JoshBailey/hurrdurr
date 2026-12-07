/**
 * Display-only path rewriting shared by the browser renderer.
 *
 * Pi tools report absolute host paths (`/home/me/worktrees/abc/src/app.ts`), but a
 * transcript header is a compact label, not a copyable path. Titles therefore show
 * tool targets relative to the session workspace (`cwd`), which is the same base
 * Pi resolved them against.
 *
 * This is presentation only: link resolution keeps using the original path (see
 * `file-links.ts`), and paths that are already relative or that have no workspace
 * to relate to are returned untouched.
 */

function segments(path: string): string[] {
  return path.split('/').filter((part) => part !== '' && part !== '.');
}

/**
 * Rewrites an absolute `path` so it is relative to the workspace directory `cwd`.
 *
 * Paths inside the workspace lose the shared prefix (`src/app.ts`); paths outside
 * it are expressed with leading `..` segments, which stays relative without
 * pretending the file belongs to the workspace. A path equal to the workspace
 * collapses to `.`. Relative paths, and absolute paths without an absolute `cwd`,
 * are returned unchanged because there is nothing to rewrite them against.
 */
export function workspaceRelativePath(path: string, cwd?: string): string {
  if (!path.startsWith('/')) return path;
  const base = cwd?.trim();
  if (!base?.startsWith('/')) return path;

  const targetParts = segments(path);
  const baseParts = segments(base);
  let shared = 0;
  while (
    shared < targetParts.length &&
    shared < baseParts.length &&
    targetParts[shared] === baseParts[shared]
  ) {
    shared += 1;
  }

  const up = baseParts.slice(shared).map(() => '..');
  return [...up, ...targetParts.slice(shared)].join('/') || '.';
}
