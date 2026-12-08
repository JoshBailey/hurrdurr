import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  imageIdFor,
  MAX_TRANSCRIPT_IMAGE_BYTES,
  sniffImageType,
  TranscriptImageStore,
} from './transcript-images';

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70]);
const GIF = Buffer.from('GIF89a-render', 'latin1');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'hurrdurr-images-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function image(bytes: Buffer, mimeType = 'image/png') {
  return { id: imageIdFor(bytes), mimeType, data: bytes.toString('base64') };
}

describe('sniffImageType', () => {
  it('recognizes the raster formats a transcript can carry', () => {
    expect(sniffImageType(PNG)).toBe('image/png');
    expect(sniffImageType(JPEG)).toBe('image/jpeg');
    expect(sniffImageType(GIF)).toBe('image/gif');
    expect(sniffImageType(WEBP)).toBe('image/webp');
  });

  it('rejects markup so a stored block can never be served as active content', () => {
    expect(sniffImageType(SVG)).toBeUndefined();
    expect(sniffImageType(Buffer.from('not an image'))).toBeUndefined();
  });
});

describe('TranscriptImageStore', () => {
  it('persists a projected image and serves it back by digest', async () => {
    const store = new TranscriptImageStore(directory);
    await store.persist([image(PNG)]);

    expect(await readFile(join(directory, imageIdFor(PNG)))).toEqual(PNG);
    await expect(store.read(imageIdFor(PNG))).resolves.toEqual({
      data: PNG,
      contentType: 'image/png',
    });
  });

  it('keeps the declared type out of the served content type', async () => {
    const store = new TranscriptImageStore(directory);
    // A block claiming to be a PNG but holding markup is dropped entirely.
    await store.persist([{ ...image(SVG), mimeType: 'image/png' }]);

    await expect(store.read(imageIdFor(SVG))).resolves.toBeUndefined();
  });

  it('reuses an existing file instead of failing on a repeated projection', async () => {
    const store = new TranscriptImageStore(directory);
    await store.persist([image(PNG)]);
    await expect(
      new TranscriptImageStore(directory).persist([image(PNG)]),
    ).resolves.toBeUndefined();
    expect(await readFile(join(directory, imageIdFor(PNG)))).toEqual(PNG);
  });

  it('skips empty and oversized blocks', async () => {
    const store = new TranscriptImageStore(directory);
    const oversized = Buffer.concat([PNG, Buffer.alloc(MAX_TRANSCRIPT_IMAGE_BYTES)]);
    await store.persist([
      { id: imageIdFor(oversized), mimeType: 'image/png', data: oversized.toString('base64') },
    ]);
    await store.persist([{ id: imageIdFor(Buffer.alloc(0)), mimeType: 'image/png', data: '' }]);

    await expect(store.read(imageIdFor(oversized))).resolves.toBeUndefined();
    await expect(store.read(imageIdFor(Buffer.alloc(0)))).resolves.toBeUndefined();
  });

  it('rejects IDs that could escape the store directory', async () => {
    const store = new TranscriptImageStore(directory);
    await writeFile(join(directory, '..', 'outside.txt'), 'secret');

    await expect(store.read('..%2Foutside.txt')).resolves.toBeUndefined();
    await expect(store.read('../../etc/passwd')).resolves.toBeUndefined();
    await expect(store.read(imageIdFor(PNG).slice(0, 42))).resolves.toBeUndefined();
  });

  it('keeps the most recent images in memory up to the byte budget', async () => {
    const store = new TranscriptImageStore(directory, 24);
    const first = image(Buffer.concat([PNG, Buffer.alloc(8, 1)]));
    const second = image(Buffer.concat([JPEG, Buffer.alloc(8, 2)]), 'image/jpeg');
    await store.persist([first, second]);

    await expect(store.read(first.id)).resolves.toBeDefined();
    await expect(store.read(second.id)).resolves.toBeDefined();
    // Both still resolve after eviction because the bytes remain on disk.
    await expect(store.read(first.id)).resolves.toBeDefined();
  });
});
