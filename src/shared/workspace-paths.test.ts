import { describe, expect, it } from 'vitest';

import { workspaceRelativePath } from './workspace-paths';

describe('workspaceRelativePath', () => {
  const workspace = '/home/user/worktrees/project';

  it('drops the workspace prefix from paths inside it', () => {
    expect(workspaceRelativePath(`${workspace}/src/app.ts`, workspace)).toBe('src/app.ts');
    expect(workspaceRelativePath(`${workspace}/src/app.ts`, `${workspace}/`)).toBe('src/app.ts');
  });

  it('collapses a path that is the workspace itself', () => {
    expect(workspaceRelativePath(workspace, workspace)).toBe('.');
    expect(workspaceRelativePath(`${workspace}/`, workspace)).toBe('.');
  });

  it('keeps sibling paths relative with leading parent segments', () => {
    expect(workspaceRelativePath('/home/user/worktrees/projectile/a.ts', workspace)).toBe(
      '../projectile/a.ts',
    );
    expect(workspaceRelativePath('/tmp/pi.log', workspace)).toBe('../../../../tmp/pi.log');
  });

  it('leaves relative paths and unknowable workspaces untouched', () => {
    expect(workspaceRelativePath('src/app.ts', workspace)).toBe('src/app.ts');
    expect(workspaceRelativePath('src/app.ts')).toBe('src/app.ts');
    expect(workspaceRelativePath('/home/user/project/src/app.ts')).toBe(
      '/home/user/project/src/app.ts',
    );
    expect(workspaceRelativePath('/home/user/project/src/app.ts', 'relative/base')).toBe(
      '/home/user/project/src/app.ts',
    );
  });

  it('normalizes redundant separators and current-directory segments', () => {
    expect(workspaceRelativePath('/home//user/worktrees/project/./src/a.ts', workspace)).toBe(
      'src/a.ts',
    );
  });
});
