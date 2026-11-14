import { runGit } from './git';

const MAX_PATCH_BYTES = 1024 * 1024;
const MAX_UNTRACKED_FILES = 200;

export async function readSessionDiff(
  cwd: string,
  baseTree: string,
  committish?: string,
): Promise<{
  patch: string;
  truncated: boolean;
}> {
  const rootResult = await runGit(cwd, ['rev-parse', '--show-toplevel'], {
    outputLimit: 4096,
  });
  const repositoryRoot = rootResult.stdout.trim();
  const diffArgs = [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--find-renames',
    baseTree,
    ...(committish ? [`${committish}^{tree}`] : []),
    '--',
  ];
  const tracked = await runGit(repositoryRoot, diffArgs);
  if (tracked.truncated || committish) {
    return { patch: tracked.stdout, truncated: tracked.truncated };
  }

  const untracked = await runGit(
    repositoryRoot,
    ['ls-files', '--others', '--exclude-standard', '-z', '--'],
    { outputLimit: 256 * 1024 },
  );
  const paths = untracked.stdout.split('\0').filter(Boolean);
  if (untracked.truncated) paths.pop();
  let truncated = untracked.truncated || paths.length > MAX_UNTRACKED_FILES;
  let patch = tracked.stdout;

  for (const path of paths.slice(0, MAX_UNTRACKED_FILES)) {
    const remaining = MAX_PATCH_BYTES - Buffer.byteLength(patch);
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    const result = await runGit(
      repositoryRoot,
      [
        'diff',
        '--no-index',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--',
        '/dev/null',
        path,
      ],
      { allowedExitCodes: [0, 1], outputLimit: remaining },
    );
    patch += result.stdout;
    if (result.truncated) {
      truncated = true;
      break;
    }
  }

  return { patch, truncated };
}
