import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

import { MAX_SERVED_FILE_BYTES, LocalFileService } from './local-files';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function workspace(): Promise<{ root: string; project: string; outside: string }> {
  const root = await mkdtemp(join(tmpdir(), 'hurrdurr-files-test-'));
  roots.push(root);
  const project = join(root, 'project');
  const outside = join(root, 'outside');
  await mkdir(project);
  await mkdir(outside);
  return { root, project, outside };
}

describe('LocalFileService', () => {
  it('serves an allowlisted image with inline disposition', async () => {
    const { project } = await workspace();
    const file = join(project, 'shot one.png');
    await writeFile(file, Buffer.from([137, 80, 78, 71]));
    const service = new LocalFileService([project]);

    const served = await service.read(file);

    expect(served.path).toBe(file);
    expect(served.contentType).toBe('image/png');
    expect(served.disposition).toBe('inline');
    expect(served.data).toEqual(Buffer.from([137, 80, 78, 71]));
  });

  it('resolves relative paths against an allowlisted working directory', async () => {
    const { project } = await workspace();
    await mkdir(join(project, 'docs'));
    await writeFile(join(project, 'docs', 'report.md'), '# Report\n');
    const service = new LocalFileService([project]);

    const served = await service.read('docs/report.md', project);

    expect(served.contentType).toBe('text/plain; charset=utf-8');
    expect(served.disposition).toBe('inline');
    expect(served.data.toString()).toBe('# Report\n');
  });

  it('rejects a working directory outside the roots and a missing working directory', async () => {
    const { project, outside } = await workspace();
    await writeFile(join(outside, 'secret.txt'), 'secret');
    const service = new LocalFileService([project]);

    await expect(service.read('secret.txt', outside)).rejects.toMatchObject({
      code: 'path_outside_roots',
      statusCode: 403,
    });
    await expect(service.read('secret.txt')).rejects.toMatchObject({
      code: 'invalid_path',
      statusCode: 400,
    });
    await expect(service.read('secret.txt', join(outside, 'missing'))).rejects.toMatchObject({
      code: 'file_not_found',
    });
  });

  it('rejects traversal, sibling prefixes, and symlinks that escape the roots', async () => {
    const { project, outside } = await workspace();
    await writeFile(join(outside, 'secret.txt'), 'secret');
    await writeFile(join(project, 'note.txt'), 'note');
    await symlink(join(outside, 'secret.txt'), join(project, 'escape.txt'));
    await symlink(join(project, 'note.txt'), join(project, 'inside.txt'));
    const sibling = `${project}-evil`;
    await mkdir(sibling);
    await writeFile(join(sibling, 'file.txt'), 'sibling');
    const service = new LocalFileService([project]);

    await expect(service.read(join(project, '..', 'outside', 'secret.txt'))).rejects.toMatchObject({
      code: 'path_outside_roots',
    });
    await expect(service.read(join(sibling, 'file.txt'))).rejects.toMatchObject({
      code: 'path_outside_roots',
    });
    await expect(service.read(join(project, 'escape.txt'))).rejects.toMatchObject({
      code: 'path_outside_roots',
    });
    await expect(service.read(join(project, 'inside.txt'))).resolves.toMatchObject({
      contentType: 'text/plain; charset=utf-8',
    });
  });

  it('denies repository metadata segments in files and directories', async () => {
    const { project } = await workspace();
    await mkdir(join(project, '.git', 'objects'), { recursive: true });
    await writeFile(join(project, '.git', 'objects', 'abc'), 'blob');
    const worktree = join(project, 'nested');
    await mkdir(worktree);
    await writeFile(join(worktree, '.git'), 'gitdir: /elsewhere\n');
    const service = new LocalFileService([project]);

    await expect(service.read(join(project, '.git', 'objects', 'abc'))).rejects.toMatchObject({
      code: 'path_denied',
      statusCode: 403,
    });
    await expect(service.read(join(worktree, '.git'))).rejects.toMatchObject({
      code: 'path_denied',
    });
  });

  it('rejects a FIFO without blocking the request', { timeout: 15_000 }, async (context) => {
    const { project } = await workspace();
    const fifo = join(project, 'pipe');
    try {
      await execFileAsync('mkfifo', [fifo]);
    } catch {
      context.skip();
      return;
    }
    const service = new LocalFileService([project]);

    const timeout = new Promise<never>((_resolve, reject) => {
      setTimeout(() => reject(new Error('read blocked on a non-regular file')), 5000).unref?.();
    });

    await expect(Promise.race([service.read(fifo), timeout])).rejects.toMatchObject({
      code: 'file_not_found',
    });
  });

  it('denies a symlink that resolves into repository metadata', async () => {
    const { project } = await workspace();
    await mkdir(join(project, '.git', 'objects'), { recursive: true });
    await writeFile(join(project, '.git', 'objects', 'abc'), 'blob');
    await symlink(join(project, '.git', 'objects', 'abc'), join(project, 'sneaky.txt'));
    const service = new LocalFileService([project]);

    await expect(service.read(join(project, 'sneaky.txt'))).rejects.toMatchObject({
      code: 'path_denied',
      statusCode: 403,
    });
  });

  it('rejects directories and oversized files', async () => {
    const { project } = await workspace();
    await mkdir(join(project, 'folder'));
    await writeFile(join(project, 'big.bin'), '');
    await truncate(join(project, 'big.bin'), MAX_SERVED_FILE_BYTES + 1);
    const service = new LocalFileService([project]);

    await expect(service.read(project)).rejects.toMatchObject({ code: 'file_not_found' });
    await expect(service.read(join(project, 'folder'))).rejects.toMatchObject({
      code: 'file_not_found',
    });
    await expect(service.read(join(project, 'big.bin'))).rejects.toMatchObject({
      code: 'file_too_large',
      statusCode: 413,
    });
  });

  it('serves markup as plain text and unknown types as attachments', async () => {
    const { project } = await workspace();
    await writeFile(join(project, 'page.html'), '<script>alert(1)</script>');
    await writeFile(join(project, 'chart.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    await writeFile(join(project, 'archive.zip'), 'PK');
    const service = new LocalFileService([project]);

    const html = await service.read(join(project, 'page.html'));
    expect(html.contentType).toBe('text/plain; charset=utf-8');
    expect(html.disposition).toBe('inline');
    expect((await service.read(join(project, 'chart.svg'))).contentType).toBe('image/svg+xml');
    const archive = await service.read(join(project, 'archive.zip'));
    expect(archive.contentType).toBe('application/octet-stream');
    expect(archive.disposition).toBe('attachment');
  });

  it('retries root canonicalization after a lazily created state directory', async () => {
    const { root } = await workspace();
    const stateDir = join(root, 'state');
    const service = new LocalFileService([stateDir]);

    await expect(service.read(join(stateDir, 'shot.png'))).rejects.toMatchObject({
      code: 'file_not_found',
    });

    await mkdir(join(stateDir, 'attachments'), { recursive: true });
    await writeFile(join(stateDir, 'attachments', 'shot.png'), Buffer.from([137, 80, 78, 71]));
    await expect(service.read(join(stateDir, 'attachments', 'shot.png'))).resolves.toMatchObject({
      contentType: 'image/png',
    });
  });

  it('reports missing files and invalid paths', async () => {
    const { project } = await workspace();
    const service = new LocalFileService([project]);

    await expect(service.read(join(project, 'missing.png'))).rejects.toMatchObject({
      code: 'file_not_found',
    });
    await expect(service.read('')).rejects.toMatchObject({ code: 'invalid_path' });
    await expect(service.read('relative.md', 'relative-base')).rejects.toMatchObject({
      code: 'invalid_path',
    });
  });
});
