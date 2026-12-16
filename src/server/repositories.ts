import { spawn } from 'node:child_process';
import { mkdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import type { CreateRepositoryInput, ProjectInfo } from '../shared/types';
import { assertCondition, ServiceError } from './errors';
import { runGit } from './git';

const REPOSITORY_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const GH_OUTPUT_LIMIT = 64 * 1024;
const GH_TIMEOUT_MS = 30_000;
const GIT_PUSH_TIMEOUT_MS = 60_000;

function ghFailure(stderr: string, stdout: string): ServiceError {
  const detail = `${stderr}\n${stdout}`.trim();
  if (
    /(not logged|authentication|http 401|gh auth login|bad credentials|requires authentication)/i.test(
      detail,
    )
  ) {
    return new ServiceError(
      503,
      'github_auth_required',
      'GitHub CLI is not authenticated on the server. Run "gh auth login" for the service user, then try again.',
    );
  }
  return new ServiceError(
    502,
    'github_command_failed',
    `GitHub CLI failed${detail ? `: ${detail.slice(0, 500)}` : '.'}`,
  );
}

function runGh(ghBin: string, args: string[], timeoutMs = GH_TIMEOUT_MS): Promise<string> {
  return new Promise<string>((resolvePromise, rejectPromise) => {
    const child = spawn(ghBin, args, {
      shell: false,
      windowsHide: true,
      env: {
        ...process.env,
        GH_PROMPT_DISABLED: '1',
        GH_NO_UPDATE_NOTIFIER: '1',
        NO_COLOR: '1',
        GIT_TERMINAL_PROMPT: '0',
      },
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;

    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(() =>
        rejectPromise(
          new ServiceError(504, 'github_timeout', 'The GitHub CLI operation timed out.'),
        ),
      );
    }, timeoutMs);
    timer.unref();

    child.stdout.on('data', (chunk: Buffer) => {
      const remaining = GH_OUTPUT_LIMIT - stdoutBytes;
      const kept = chunk.subarray(0, Math.max(0, remaining));
      if (kept.length) stdout.push(kept);
      stdoutBytes += kept.length;
    });
    child.stderr.on('data', (chunk: Buffer) => {
      const remaining = GH_OUTPUT_LIMIT - stderrBytes;
      const kept = chunk.subarray(0, Math.max(0, remaining));
      if (kept.length) stderr.push(kept);
      stderrBytes += kept.length;
    });
    child.on('error', (cause: NodeJS.ErrnoException) => {
      finish(() => {
        if (cause.code === 'ENOENT') {
          rejectPromise(
            new ServiceError(
              503,
              'github_cli_unavailable',
              'The GitHub CLI (gh) is not available on the server. Install and authenticate it to create repositories.',
            ),
          );
          return;
        }
        rejectPromise(
          new ServiceError(
            500,
            'github_cli_unavailable',
            `Could not run the GitHub CLI: ${cause.message}`,
          ),
        );
      });
    });
    child.on('close', (exitCode) => {
      const output = Buffer.concat(stdout).toString('utf8');
      const errors = Buffer.concat(stderr).toString('utf8');
      if (exitCode === 0) {
        finish(() => resolvePromise(output));
        return;
      }
      finish(() => rejectPromise(ghFailure(errors, output)));
    });
  });
}

/**
 * Creates projects beneath PROJECTS_ROOT with the same layout as existing projects:
 * a local Git repository on `main`, an SSH `origin` remote, and an upstream branch
 * tracking a newly created GitHub repository. Repository creation uses the GitHub CLI
 * so authentication, ownership, and the new remote stay in one authoritative place.
 */
export class RepositoryService {
  constructor(
    readonly projectsRoot: string,
    private readonly ghBin = 'gh',
  ) {}

  async create(input: CreateRepositoryInput): Promise<ProjectInfo> {
    const name = input.name.trim();
    assertCondition(
      REPOSITORY_NAME_PATTERN.test(name),
      400,
      'invalid_repository_name',
      'Use 1–100 letters, digits, dots, underscores, or hyphens, starting with a letter or digit.',
    );
    const visibility = input.visibility ?? 'private';
    const root = await realpath(this.projectsRoot).catch(() => {
      throw new ServiceError(
        500,
        'projects_root_unavailable',
        'The configured PROJECTS_ROOT directory is not available.',
      );
    });
    const path = resolve(root, name);
    assertCondition(
      dirname(path) === root,
      400,
      'invalid_repository_name',
      'Repositories must be created directly inside PROJECTS_ROOT.',
    );
    assertCondition(
      !(await stat(path).catch(() => undefined)),
      409,
      'repository_exists',
      `A project named ${name} already exists.`,
    );

    // Resolve the owner before creating anything local: an unauthenticated gh must
    // fail without leaving a half-created directory behind.
    const owner = (await runGh(this.ghBin, ['api', 'user', '--jq', '.login'])).trim();
    assertCondition(
      /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner),
      502,
      'github_command_failed',
      'GitHub CLI did not return a valid account login.',
    );

    try {
      await mkdir(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new ServiceError(409, 'repository_exists', `A project named ${name} already exists.`);
      }
      throw error;
    }

    let remoteCreated = false;
    try {
      await runGit(path, ['init', '--quiet', '--initial-branch=main']);
      await writeFile(join(path, 'README.md'), `# ${name}\n`);
      await runGit(path, ['add', 'README.md']);
      await runGit(path, ['commit', '--quiet', '-m', 'Initial commit']);
      await runGh(this.ghBin, ['repo', 'create', `${owner}/${name}`, `--${visibility}`]);
      remoteCreated = true;
      await runGit(path, ['remote', 'add', 'origin', `git@github.com:${owner}/${name}.git`]);
      await runGit(path, ['push', '--quiet', '--set-upstream', 'origin', 'main'], {
        timeoutMs: GIT_PUSH_TIMEOUT_MS,
      });
      return { name, path };
    } catch (error) {
      if (remoteCreated) {
        await runGh(this.ghBin, ['repo', 'delete', `${owner}/${name}`, '--yes'], 15_000).catch(
          () => undefined,
        );
      }
      await rm(path, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
  }
}
