import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import sharp from 'sharp';

const source = resolve('artwork/derp-ram.webp');
const output = resolve('public/icons');
await mkdir(output, { recursive: true });

for (const size of [192, 512]) {
  await sharp(source)
    .resize(size, size)
    .png()
    .toFile(resolve(output, `icon-${size}.png`));
}

// The source already includes its full-bleed tile and keeps the ram within the
// maskable safe area, so the same artwork works without an additional inset.
await sharp(source).resize(512, 512).png().toFile(resolve(output, 'icon-maskable-512.png'));
await sharp(source).resize(256, 256).webp({ quality: 90 }).toFile(resolve(output, 'derp-ram.webp'));

console.log(`Generated Hurrdurr icons in ${output}`);
