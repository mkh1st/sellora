import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const sharp = require('sharp');

const SRC_SVG = path.resolve('public/favicon.svg');
const BG = '#0F172A';

const lightSvg = await fs.readFile(SRC_SVG, 'utf8');
const darkSvgBuf = Buffer.from(lightSvg.replaceAll('#0F172A', '#334155'));

await fs.mkdir('public/icons', { recursive: true });
for (const d of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
  await fs.mkdir(`twa/app/src/main/res/mipmap-${d}`, { recursive: true });
  await fs.mkdir(`twa/app/src/main/res/drawable-${d}`, { recursive: true });
}

// 1. Transparent PNGs
const transparentTargets = [
  ['public/favicon-32x32.png', 32],
  ['public/icons/icon-192.png', 192],
  ['public/icons/icon-512.png', 512],
];

for (const [out, size] of transparentTargets) {
  await sharp(SRC_SVG, { density: 600 }).resize(size, size).png().toFile(out);
}

// 2. Multi-size favicon.ico (16, 32, 48 PNG-encoded ICO)
const icoSizes = [16, 32, 48];
const icoImages = await Promise.all(
  icoSizes.map((size) => sharp(SRC_SVG, { density: 600 }).resize(size, size).png().toBuffer()),
);
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // Reserved
header.writeUInt16LE(1, 2); // Type: ICO
header.writeUInt16LE(icoImages.length, 4);

let offset = 6 + icoImages.length * 16;
const entries = icoImages.map((buf, index) => {
  const size = icoSizes[index];
  const entry = Buffer.alloc(16);
  entry.writeUInt8(size === 256 ? 0 : size, 0);
  entry.writeUInt8(size === 256 ? 0 : size, 1);
  entry.writeUInt8(0, 2);
  entry.writeUInt8(0, 3);
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(buf.length, 8);
  entry.writeUInt32LE(offset, 12);
  offset += buf.length;
  return entry;
});
await fs.writeFile('public/favicon.ico', Buffer.concat([header, ...entries, ...icoImages]));

// 3. Maskable / Adaptive / Solid #0F172A Icons (20% safe-zone padding -> 0.64 inner)
const maskableTargets = [
  ['public/apple-touch-icon.png', 180, true],
  ['public/icons/icon-maskable-512.png', 512, false],
  ['twa/store_icon.png', 512, true],
  ['twa/play-store-icon.png', 512, true],
  ['twa/app/src/main/res/mipmap-mdpi/ic_launcher.png', 48, false],
  ['twa/app/src/main/res/mipmap-hdpi/ic_launcher.png', 72, false],
  ['twa/app/src/main/res/mipmap-xhdpi/ic_launcher.png', 96, false],
  ['twa/app/src/main/res/mipmap-xxhdpi/ic_launcher.png', 144, false],
  ['twa/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png', 192, false],
  ['twa/app/src/main/res/mipmap-mdpi/ic_maskable.png', 82, false],
  ['twa/app/src/main/res/mipmap-hdpi/ic_maskable.png', 123, false],
  ['twa/app/src/main/res/mipmap-xhdpi/ic_maskable.png', 164, false],
  ['twa/app/src/main/res/mipmap-xxhdpi/ic_maskable.png', 246, false],
  ['twa/app/src/main/res/mipmap-xxxhdpi/ic_maskable.png', 328, false],
];

for (const [out, size, opaque] of maskableTargets) {
  const inner = Math.round(size * 0.64);
  const logoBuf = await sharp(darkSvgBuf, { density: 600 })
    .resize(inner, inner)
    .png()
    .toBuffer();
  let img = sharp({
    create: { width: size, height: size, channels: 4, background: BG },
  }).composite([{ input: logoBuf, gravity: 'center' }]);
  if (opaque) img = img.flatten({ background: BG });
  await img.png().toFile(out);
}

// 4. TWA splash screen drawables (#0F172A background with centered mark)
const splashTargets = [
  ['twa/app/src/main/res/drawable-mdpi/splash.png', 300],
  ['twa/app/src/main/res/drawable-hdpi/splash.png', 450],
  ['twa/app/src/main/res/drawable-xhdpi/splash.png', 600],
  ['twa/app/src/main/res/drawable-xxhdpi/splash.png', 900],
  ['twa/app/src/main/res/drawable-xxxhdpi/splash.png', 1200],
];

for (const [out, size] of splashTargets) {
  const inner = Math.round(size * 0.56);
  const logoBuf = await sharp(darkSvgBuf, { density: 600 })
    .resize(inner, inner)
    .png()
    .toBuffer();
  await sharp({
    create: { width: size, height: size, channels: 4, background: BG },
  })
    .composite([{ input: logoBuf, gravity: 'center' }])
    .png()
    .toFile(out);
}

console.log('Generated all Sellora web, PWA, and TWA icons.');
