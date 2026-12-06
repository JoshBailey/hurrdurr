import type { ProjectInfo, SessionSummary } from '../shared/types';

function withoutTrailingSlashes(path: string): string {
  return path.replace(/\/+$/, '');
}

/**
 * Human-readable repository name for a session, used instead of raw paths in the UI.
 *
 * Pi records a session's `cwd`, which for Hurrdurr-managed worktrees is an opaque worktree
 * directory. The backend therefore decorates those summaries with `repositoryName` taken from
 * workspace metadata; everything else falls back to the project the `cwd` belongs to, then to
 * the final path segment.
 */
export function repositoryName(session: SessionSummary, projects: ProjectInfo[] = []): string {
  if (session.repositoryName) return session.repositoryName;
  const cwd = withoutTrailingSlashes(session.cwd);
  const project = projects.find((candidate) => {
    const path = withoutTrailingSlashes(candidate.path);
    return cwd === path || cwd.startsWith(`${path}/`);
  });
  if (project) return project.name;
  return cwd.split('/').at(-1) || 'Unknown repository';
}
