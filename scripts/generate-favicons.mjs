import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const sourceLogoPath = path.join(rootDir, 'apps', 'landing', 'public', 'img', 'brand', 'logo-960.webp');

if (!fs.existsSync(sourceLogoPath)) {
  console.error('Source brand logo not found:', sourceLogoPath);
  process.exit(1);
}

const targetDirs = [
  path.join(rootDir, 'apps', 'landing', 'public'),
  path.join(rootDir, 'apps', 'web', 'public'),
  path.join(rootDir, 'apps', 'admin', 'public'),
];

const iconSizes = [
  { name: 'favicon-16x16.png', size: 16 },
  { name: 'favicon-32x32.png', size: 32 },
  { name: 'favicon-48x48.png', size: 48 },
  { name: 'apple-touch-icon.png', size: 180 },
  { name: 'android-chrome-192x192.png', size: 192 },
  { name: 'android-chrome-512x512.png', size: 512 },
];

/**
 * Wraps a PNG buffer into a valid single-image ICO container (Vista+ standard).
 */
function wrapPngInIco(pngBuffer, size) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(1, 4); // count = 1

  const entry = Buffer.alloc(16);
  entry.writeUInt8(size >= 256 ? 0 : size, 0); // width
  entry.writeUInt8(size >= 256 ? 0 : size, 1); // height
  entry.writeUInt8(0, 2); // color palette
  entry.writeUInt8(0, 3); // reserved
  entry.writeUInt16LE(1, 4); // color planes
  entry.writeUInt16LE(32, 6); // bpp
  entry.writeUInt32LE(pngBuffer.length, 8); // byte size
  entry.writeUInt32LE(6 + 16, 12); // offset

  return Buffer.concat([header, entry, pngBuffer]);
}

async function run() {
  // Crop centered square from 16:9 emblem so badge sits crisp inside circle/square favicons
  const metadata = await sharp(sourceLogoPath).metadata();
  const minSide = Math.min(metadata.width || 540, metadata.height || 540);
  const left = Math.max(0, Math.floor(((metadata.width || 960) - minSide) / 2));
  const top = Math.max(0, Math.floor(((metadata.height || 540) - minSide) / 2));

  const squareMaster = await sharp(sourceLogoPath)
    .extract({ left, top, width: minSide, height: minSide })
    .png()
    .toBuffer();

  const generatedBuffers = {};
  for (const spec of iconSizes) {
    generatedBuffers[spec.name] = await sharp(squareMaster)
      .resize(spec.size, spec.size, { fit: 'cover' })
      .png({ compressionLevel: 9 })
      .toBuffer();
  }

  const icoBuffer = wrapPngInIco(generatedBuffers['favicon-32x32.png'], 32);

  const manifest = JSON.stringify(
    {
      name: 'ABrainoConscious by Naman',
      short_name: 'ABrainoConscious',
      description: 'Live challenges & structured courses for mind, emotions, studies, and habits.',
      icons: [
        { src: '/android-chrome-192x192.png', sizes: '192x192', type: 'image/png' },
        { src: '/android-chrome-512x512.png', sizes: '512x512', type: 'image/png' },
      ],
      theme_color: '#040C0E',
      background_color: '#040C0E',
      display: 'standalone',
    },
    null,
    2
  );

  for (const dir of targetDirs) {
    fs.mkdirSync(dir, { recursive: true });
    for (const [filename, buf] of Object.entries(generatedBuffers)) {
      fs.writeFileSync(path.join(dir, filename), buf);
    }
    fs.writeFileSync(path.join(dir, 'favicon.ico'), icoBuffer);
    fs.writeFileSync(path.join(dir, 'site.webmanifest'), manifest);
    console.log('Generated favicon set in', path.relative(rootDir, dir));
  }
}

run().catch((err) => {
  console.error('Failed generating favicons:', err);
  process.exit(1);
});
