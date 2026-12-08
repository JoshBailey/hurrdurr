import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { TRANSCRIPT_IMAGE_ID_PATTERN } from '../shared/images';

/** An image block as it appears in Pi's JSONL, before it is projected to a reference. */
export interface ProjectedImage {
  id: string;
  mimeType: string;
  data: string;
}

/** Keeps recently served images in memory so scrolling a transcript does not hit the disk. */
const MAX_CACHED_BYTES = 24 * 1024 * 1024;

/** Images larger than this are not served; a transcript block this large is pathological. */
export const MAX_TRANSCRIPT_IMAGE_BYTES = 8 * 1024 * 1024;

export function imageIdFor(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('base64url');
}

/**
 * Identifies a raster image from its magic bytes.
 *
 * The content type is derived from the stored bytes instead of trusting the JSONL, and only
 * raster formats are recognized: an SVG block would be served as markup that can run script
 * from this origin, so it is deliberately not in this list.
 */
export function sniffImageType(bytes: Buffer): string | undefined {
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 6) {
    const header = bytes.subarray(0, 6).toString('latin1');
    if (header === 'GIF87a' || header === 'GIF89a') return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = bytes.subarray(8, 12).toString('latin1');
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  return undefined;
}

/**
 * Content-addressed store for images embedded in Pi transcripts.
 *
 * Pi's JSONL is authoritative, but it only ever holds the image inline. Reading a transcript
 * decodes each block once and writes it here under its digest, which keeps the transcript
 * payload small while still letting the client load any image by ID forever.
 */
export class TranscriptImageStore {
  private readonly persisted = new Set<string>();
  private readonly cache = new Map<string, { data: Buffer; contentType: string }>();
  private cachedBytes = 0;

  constructor(
    readonly directory: string,
    private readonly maxCachedBytes = MAX_CACHED_BYTES,
  ) {}

  /** Stores newly projected images. Repeats and invalid blocks are skipped. */
  async persist(images: readonly ProjectedImage[]): Promise<void> {
    const pending = images.filter((image) => !this.persisted.has(image.id));
    if (pending.length === 0) return;
    await mkdir(this.directory, { recursive: true });
    for (const image of pending) {
      const bytes = Buffer.from(image.data, 'base64');
      // An unknown or oversized block is left unserved rather than written under a wrong type.
      if (bytes.length === 0 || bytes.length > MAX_TRANSCRIPT_IMAGE_BYTES) continue;
      if (!sniffImageType(bytes)) continue;
      try {
        // `wx` keeps a concurrent reader's file from being truncated by a duplicate write.
        await writeFile(join(this.directory, image.id), bytes, { flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      this.persisted.add(image.id);
    }
  }

  async read(id: string): Promise<{ data: Buffer; contentType: string } | undefined> {
    if (!TRANSCRIPT_IMAGE_ID_PATTERN.test(id)) return undefined;
    const cached = this.cache.get(id);
    if (cached) return cached;
    let data: Buffer;
    try {
      data = await readFile(join(this.directory, id));
    } catch {
      return undefined;
    }
    const contentType = sniffImageType(data);
    if (!contentType) return undefined;
    this.remember(id, { data, contentType });
    return { data, contentType };
  }

  private remember(id: string, value: { data: Buffer; contentType: string }): void {
    if (value.data.byteLength > this.maxCachedBytes) return;
    this.cache.set(id, value);
    this.cachedBytes += value.data.byteLength;
    for (const [key, entry] of this.cache) {
      if (this.cachedBytes <= this.maxCachedBytes) break;
      this.cache.delete(key);
      this.cachedBytes -= entry.data.byteLength;
    }
  }
}
