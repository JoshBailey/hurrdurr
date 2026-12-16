import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { RepositoryService } from './repositories';

const exec = promisify(execFile);
const tempDirs: string[] = [];
const previousEnv = { ...process.env };

beforeEach(() => {
  process.env.GIT_AUTHOR_NAME = 'Hurrdurr Tests';
  process.env.GIT_AUTHOR_EMAIL = 'tests@example.invalid';
  process.env.GIT_COMMITTER_NAME = 'Hurrdurr Tests';
  process.env.GIT_COMMITTER_EMAIL = 'tests@example.invalid';
});

afterEach(async () => {
  process.env = { ...previousEnv };
  delete process.env.FAKE_GH_LOG;
  delete process.env.FAKE_GH_AUTH_FAIL;
  delete process.env.FAKE_GH_FAIL_CREATE;
  delete process.env.GIT_CONFIG_COUNT;
  delete process.env.GIT_CONFIG_KEY_0;
  delete process.env.GIT_CONFIG_VALUE_0;
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fakeGh(root: string): Promise<string> {
  const path = join(root, 'bin', 'gh');
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    `#!/bin/sh
if [ -n "$FAKE_GH_LOG" ]; then printf '%s\\n' "$*" >> "$FAKE_GH_LOG"; fi
if [ "$1" = "api" ] && [ "$2" = "user" ]; then
  if [ -n "$FAKE_GH_AUTH_FAIL" ]; then
    echo "HTTP 401: Requires authentication" >&2
    exit 1
  fi
  echo "JoshBailey"
  exit 0
fi
if [ "$1" = "repo" ] && [ "$2" = "create" ]; then
  if [ -n "$FAKE_GH_FAIL_CREATE" ]; then
    echo "$FAKE_GH_FAIL_CREATE" >&2
    exit 1
  fi
  exit 0
fi
if [ "$1" = "repo" ] && [ "$2" = "delete" ]; then
  exit 0
fi
exit 0
`,
    { mode: 0o755 },
  );
  return path;
}

async function stateWithFakeGh() {
  const root = await mkdtemp(join(tmpdir(), 'hurrdurr-repositories-'));
  tempDirs.push(root);
  const projectsRoot = join(root, 'projects');
  await mkdir(projectsRoot, { recursive: true });
  const ghBin = await fakeGh(root);
  process.env.FAKE_GH_LOG = join(root, 'gh.log');
  // Redirect the SSH GitHub remote to a test-owned bare repository, matching the
  // production remote URL without touching the network.
  const remotesRoot = join(root, 'remotes');
  await mkdir(remotesRoot, { recursive: true });
  process.env.GIT_CONFIG_COUNT = '1';
  process.env.GIT_CONFIG_KEY_0 = `url.${remotesRoot}/.insteadOf`;
  process.env.GIT_CONFIG_VALUE_0 = 'git@github.com:';
  return {
    root,
    projectsRoot,
    ghBin,
    remotesRoot,
    service: new RepositoryService(projectsRoot, ghBin),
    log: join(root, 'gh.log'),
  };
}

async function bareRemote(remotesRoot: string, owner: string, name: string): Promise<string> {
  const path = join(remotesRoot, owner, `${name}.git`);
  await mkdir(dirname(path), { recursive: true });
  await exec('git', ['init', '--bare', '--quiet', path]);
  return path;
}

describe('RepositoryService', () => {
  it('initializes main with a starter commit and pushes an upstream branch to GitHub', async () => {
    const state = await stateWithFakeGh();
    const bare = await bareRemote(state.remotesRoot, 'JoshBailey', 'new-project');

    const project = await state.service.create({ name: 'new-project' });

    expect(project).toEqual({
      name: 'new-project',
      path: join(await realpath(state.projectsRoot), 'new-project'),
    });
    expect(await readFile(join(project.path, 'README.md'), 'utf8')).toBe('# new-project\n');
    expect(
      (await exec('git', ['-C', project.path, 'branch', '--show-current'])).stdout.trim(),
    ).toBe('main');
    expect(
      (
        await exec('git', ['-C', project.path, 'config', '--get', 'remote.origin.url'])
      ).stdout.trim(),
    ).toBe('git@github.com:JoshBailey/new-project.git');
    expect(
      (
        await exec('git', [
          '-C',
          project.path,
          'rev-parse',
          '--abbrev-ref',
          '--symbolic-full-name',
          '@{u}',
        ])
      ).stdout.trim(),
    ).toBe('origin/main');
    expect((await exec('git', ['-C', project.path, 'log', '--format=%s'])).stdout.trim()).toBe(
      'Initial commit',
    );
    expect(
      (await exec('git', ['-C', bare, 'log', '--format=%s', 'refs/heads/main'])).stdout.trim(),
    ).toBe('Initial commit');

    const log = await readFile(state.log, 'utf8');
    expect(log).toContain('api user --jq .login');
    expect(log).toContain('repo create JoshBailey/new-project --private');
  });

  it('passes the selected visibility to GitHub', async () => {
    const state = await stateWithFakeGh();
    await bareRemote(state.remotesRoot, 'JoshBailey', 'public-project');

    await state.service.create({ name: 'public-project', visibility: 'public' });

    expect(await readFile(state.log, 'utf8')).toContain(
      'repo create JoshBailey/public-project --public',
    );
  });

  it('rejects invalid names and existing paths before calling GitHub', async () => {
    const state = await stateWithFakeGh();
    await mkdir(join(state.projectsRoot, 'taken'));

    for (const name of ['', 'bad name', '../escape', '.hidden', '-flag']) {
      await expect(state.service.create({ name })).rejects.toMatchObject({
        code: 'invalid_repository_name',
      });
    }
    await expect(state.service.create({ name: 'taken' })).rejects.toMatchObject({
      code: 'repository_exists',
    });
    await expect(stat(state.log)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reports an unauthenticated GitHub CLI without creating a local directory', async () => {
    const state = await stateWithFakeGh();
    process.env.FAKE_GH_AUTH_FAIL = '1';

    await expect(state.service.create({ name: 'needs-auth' })).rejects.toMatchObject({
      code: 'github_auth_required',
    });
    await expect(stat(join(state.projectsRoot, 'needs-auth'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('removes the local directory when GitHub repository creation fails', async () => {
    const state = await stateWithFakeGh();
    process.env.FAKE_GH_FAIL_CREATE = 'HTTP 500: upstream error';

    await expect(state.service.create({ name: 'failed-remote' })).rejects.toMatchObject({
      code: 'github_command_failed',
    });
    await expect(stat(join(state.projectsRoot, 'failed-remote'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('removes the local directory and attempts remote cleanup when push fails', async () => {
    const state = await stateWithFakeGh();

    await expect(state.service.create({ name: 'push-fails' })).rejects.toMatchObject({
      code: 'git_command_failed',
    });
    await expect(stat(join(state.projectsRoot, 'push-fails'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    const log = await readFile(state.log, 'utf8');
    expect(log).toContain('repo create JoshBailey/push-fails --private');
    expect(log).toContain('repo delete JoshBailey/push-fails --yes');
  });
});
