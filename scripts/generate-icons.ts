import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import sharp from 'sharp';

const source = resolve('artwork/hurrdurr.png');
const output = resolve('public/icons');
const dawnBase = '#faf4ed';
await mkdir(output, { recursive: true });

const transparent = await sharp(source).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
// Fully transparent pixels are black in the supplied master. Give them the
// Dawn base RGB value so resizing cannot introduce dark fringes at alpha edges.
for (let index = 0; index < transparent.data.length; index += 4) {
  if (transparent.data[index + 3] !== 0) continue;
  transparent.data[index] = 250;
  transparent.data[index + 1] = 244;
  transparent.data[index + 2] = 237;
}

/** Resize the transparent master without retaining invisible dark fringe pixels. */
async function renderTransparentIcon(size: number): Promise<Buffer> {
  const rendered = await sharp(transparent.data, { raw: transparent.info })
    .resize(size, size, {
      fit: 'contain',
      background: { r: 250, g: 244, b: 237, alpha: 0 },
    })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const minimumVisibleAlpha = 4;
  for (let index = 0; index < rendered.data.length; index += 4) {
    if (rendered.data[index + 3]! >= minimumVisibleAlpha) continue;
    rendered.data[index] = 250;
    rendered.data[index + 1] = 244;
    rendered.data[index + 2] = 237;
    rendered.data[index + 3] = 0;
  }
  return sharp(rendered.data, { raw: rendered.info }).png().toBuffer();
}

for (const size of [16, 32, 192, 512]) {
  const filename = size < 192 ? `favicon-${size}.png` : `icon-${size}.png`;
  await writeFile(resolve(output, filename), await renderTransparentIcon(size));
}

// PNG-compressed ICO frames are supported by modern browsers and avoid the
// malformed 15/31/46-pixel-wide frames in the supplied favicon.ico.
const faviconSizes = [16, 32, 48];
const faviconFrames = await Promise.all(faviconSizes.map(renderTransparentIcon));
const faviconHeader = Buffer.alloc(6);
faviconHeader.writeUInt16LE(1, 2);
faviconHeader.writeUInt16LE(faviconFrames.length, 4);
const faviconDirectory = Buffer.alloc(faviconFrames.length * 16);
let faviconOffset = faviconHeader.length + faviconDirectory.length;
for (const [index, frame] of faviconFrames.entries()) {
  const size = faviconSizes[index]!;
  const entry = index * 16;
  faviconDirectory[entry] = size;
  faviconDirectory[entry + 1] = size;
  faviconDirectory.writeUInt16LE(1, entry + 4);
  faviconDirectory.writeUInt16LE(32, entry + 6);
  faviconDirectory.writeUInt32LE(frame.length, entry + 8);
  faviconDirectory.writeUInt32LE(faviconOffset, entry + 12);
  faviconOffset += frame.length;
}
await writeFile(
  resolve(output, 'favicon.ico'),
  Buffer.concat([faviconHeader, faviconDirectory, ...faviconFrames]),
);

// Maskable and Apple icons need an opaque canvas; keep the transparent master
// inside the maskable safe area rather than cropping its horn or tongue.
for (const [size, filename, scale] of [
  [180, 'apple-touch-icon.png', 0.82],
  [512, 'icon-maskable-512.png', 0.8],
] as const) {
  const artwork = await sharp(source)
    .flatten({ background: dawnBase })
    .resize(Math.round(size * scale), Math.round(size * scale), {
      fit: 'contain',
      background: dawnBase,
    })
    .png()
    .toBuffer();
  await sharp({
    create: { width: size, height: size, channels: 4, background: dawnBase },
  })
    .composite([{ input: artwork, gravity: 'center' }])
    .png()
    .toFile(resolve(output, filename));
}

// Android draws `badge` as a monochrome mask in the status bar, so the coloured app icon
// arrives as a grey blob. This is the artwork's own alpha channel painted white, which
// keeps the silhouette recognisable at 72 px.
async function renderStatusBarBadge(size: number): Promise<Buffer> {
  const { data, info } = await sharp(source)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const silhouette = Buffer.alloc(info.width * info.height * 4);
  for (let index = 0; index < data.length; index += 4) {
    const alpha = data[index + 3]!;
    // Ignore near-transparent fringes so the silhouette keeps a clean edge.
    silhouette[index] = 255;
    silhouette[index + 1] = 255;
    silhouette[index + 2] = 255;
    silhouette[index + 3] = alpha < 24 ? 0 : alpha;
  }
  return sharp(silhouette, { raw: info })
    .resize(size, size, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } })
    .png()
    .toBuffer();
}

await writeFile(resolve(output, 'badge-72.png'), await renderStatusBarBadge(72));

console.log(`Generated Hurrdurr icons in ${output}`);
