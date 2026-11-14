import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { formatPromptWithAttachments, PromptAttachmentStore } from './prompt-attachments';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('PromptAttachmentStore', () => {
  it('stages exact file contents privately with safe, unique names', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-attachment-test-'));
    roots.push(root);
    const store = new PromptAttachmentStore(root);

    const staged = await store.stage([
      {
        name: '../notes\n.txt',
        mimeType: 'text/plain',
        data: Buffer.from('hello file').toString('base64'),
      },
      {
        name: '..\\image.png',
        mimeType: 'image/png',
        data: Buffer.from([137, 80, 78, 71]).toString('base64'),
      },
    ]);

    expect(basename(staged.paths[0]!)).toBe('01-notes_.txt');
    expect(basename(staged.paths[1]!)).toBe('02-image.png');
    expect(dirname(staged.paths[0]!)).toBe(dirname(staged.paths[1]!));
    expect((await stat(dirname(staged.paths[0]!))).mode & 0o777).toBe(0o700);
    expect((await stat(staged.paths[0]!)).mode & 0o777).toBe(0o600);
    await expect(readFile(staged.paths[0]!, 'utf8')).resolves.toBe('hello file');
    await expect(readFile(staged.paths[1]!)).resolves.toEqual(Buffer.from([137, 80, 78, 71]));

    const prompt = formatPromptWithAttachments('Inspect these', staged.paths);
    expect(prompt).toContain('<attached_files>');
    expect(prompt).toContain(staged.paths[0]);
    expect(prompt).toContain(staged.paths[1]);
    expect(prompt).toMatch(/Inspect these$/);
    expect(formatPromptWithAttachments('', staged.paths)).toContain('Review the attached file(s).');

    const directory = dirname(staged.paths[0]!);
    await staged.discard();
    await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects invalid or empty data without creating files', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hurrdurr-attachment-test-'));
    roots.push(root);
    const store = new PromptAttachmentStore(root);

    await expect(
      store.stage([{ name: 'bad.bin', mimeType: 'application/octet-stream', data: '***=' }]),
    ).rejects.toMatchObject({ code: 'invalid_attachment' });
    await expect(
      store.stage([{ name: 'empty.txt', mimeType: 'text/plain', data: '' }]),
    ).rejects.toMatchObject({ code: 'invalid_attachment' });
    expect(await readdir(root)).toEqual([]);
  });

  it('returns no paths for text-only prompts', async () => {
    const store = new PromptAttachmentStore('/root/that/does/not/need/to/exist');
    await expect(store.stage([])).resolves.toEqual({ paths: [], discard: expect.any(Function) });
  });
});
