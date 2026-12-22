// Builds the Apple touch icon from the PodNotes mark, public/brand/podnotes-mark.svg,
// and the social preview, public/screenshots/og.png, from public/brand/og.svg.
// The site uses the mark itself as its favicon.
// Run from the repo root after changing either:
//
//   node docs/scripts/brand.mjs
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const publicDir = fileURLToPath(new URL("../public", import.meta.url));
const source = path.join(publicDir, "brand", "podnotes-mark.svg");
const svg = await fs.readFile(source);
const tile = svg.toString().match(/<rect width="64" height="64"[^>]*fill="([^"]+)"/)[1];

// Rasterizes the 64-unit mark at `size` pixels, oversampled for clean edges.
const render = (size) => sharp(svg, { density: (72 * size * 4) / 64 }).resize(size, size);

// iOS rounds the icon itself and fills transparent corners with black, so the
// touch icon is a full square in the tile color.
await render(180)
	.flatten({ background: tile })
	.png()
	.toFile(path.join(publicDir, "apple-touch-icon.png"));
console.log(`Wrote the touch icon from ${path.relative(process.cwd(), source)}`);

await sharp(path.join(publicDir, "brand", "og.svg"))
	.resize(1200, 630)
	.png({ compressionLevel: 9, palette: true })
	.toFile(path.join(publicDir, "screenshots", "og.png"));
console.log("Wrote the social preview from docs/public/brand/og.svg");
