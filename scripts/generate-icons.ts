import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import sharp from 'sharp';

const output = resolve('public/icons');
await mkdir(output, { recursive: true });

function icon(size: number, maskable = false): Buffer {
  const inset = maskable ? size * 0.14 : 0;
  const radius = maskable ? 0 : size * 0.2;
  const fontSize = size * 0.54;
  const svg = `
    <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${size}" height="${size}" fill="#101418"/>
      <rect x="${inset}" y="${inset}" width="${size - 2 * inset}" height="${size - 2 * inset}" rx="${radius}" fill="#172127"/>
      <path d="M ${size * 0.28} ${size * 0.25} V ${size * 0.75} M ${size * 0.28} ${size * 0.5} H ${size * 0.72} M ${size * 0.72} ${size * 0.25} V ${size * 0.75}" stroke="#65e6bd" stroke-width="${size * 0.085}" stroke-linecap="round"/>
      <circle cx="${size * 0.78}" cy="${size * 0.22}" r="${size * 0.055}" fill="#a7f3d0"/>
    </svg>`;
  return Buffer.from(svg);
}

for (const size of [192, 512]) {
  await sharp(icon(size))
    .png()
    .toFile(resolve(output, `icon-${size}.png`));
}
await sharp(icon(512, true)).png().toFile(resolve(output, 'icon-maskable-512.png'));
console.log(`Generated icons in ${output}`);
