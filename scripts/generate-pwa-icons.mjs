// Renders public/icons/*.png from app/icon.svg. Run: pnpm icons:generate
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'public', 'icons');
const svg = await readFile(join(root, 'app', 'icon.svg'));
const BACKGROUND = '#121212';

// High density so the 32px vector stays crisp when rasterised at 512px.
const render = (size) => sharp(svg, { density: 72 * (size / 32) * 2 }).resize(size, size);

await mkdir(outDir, { recursive: true });
for (const size of [192, 512]) {
  await render(size).png().toFile(join(outDir, `icon-${size}.png`));

  // Maskable: artwork at 80% centred on a solid square, inside the safe zone.
  const inner = Math.round(size * 0.8);
  const art = await render(inner).png().toBuffer();
  await sharp({ create: { width: size, height: size, channels: 4, background: BACKGROUND } })
    .composite([{ input: art, gravity: 'centre' }])
    .png()
    .toFile(join(outDir, `maskable-${size}.png`));
}
console.log('Wrote PWA icons to', outDir);
