#!/usr/bin/env node
/*
 * Lafiya capture app - icon generator.
 *
 * Writes app/icons/icon-192.png and app/icons/icon-512.png from scratch.
 * Standard library only (zlib for the deflate stream); no image dependency and
 * nothing fetched. Plum-to-magenta vertical background, a plain white "L" glyph,
 * and the glyph kept inside the middle 80% so a maskable crop cannot clip it.
 *
 *   node tools/make-icons.mjs
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, "..", "app", "icons");

// The same two stops as the app's header band (app/styles.css).
const BACKGROUND_TOP = [0x36, 0x01, 0x19]; // #360119
const BACKGROUND_BOTTOM = [0x9c, 0x03, 0x48]; // #9C0348
const GLYPH = [0xff, 0xff, 0xff];

/* ---------- minimal PNG encoder (RGB, 8-bit, no interlace) ---------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

function encodePng(width, height, pixels) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour RGB
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // no interlace

  // Raw scanlines, each prefixed with filter type 0.
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    signature,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/* ---------- the drawing ---------- */

/**
 * Geometry as fractions of the side, all inside the middle 80% (the maskable
 * safe zone is a circle of diameter 80%, and every corner below sits inside it).
 */
const STEM = { x0: 0.3, x1: 0.42, y0: 0.24, y1: 0.76 };
const FOOT = { x0: 0.3, x1: 0.66, y0: 0.64, y1: 0.76 };

/**
 * Background at one row: plum at the top, magenta at the bottom. Integer-only
 * arithmetic on both sides, so two runs of this file write identical bytes.
 */
function background(y, size) {
  const step = size > 1 ? y : 0;
  const span = size > 1 ? size - 1 : 1;
  return [0, 1, 2].map((channel) =>
    Math.round(
      BACKGROUND_TOP[channel] +
        ((BACKGROUND_BOTTOM[channel] - BACKGROUND_TOP[channel]) * step) / span
    )
  );
}

function draw(size) {
  const pixels = Buffer.alloc(size * size * 3);
  const px = (x, y, rgb) => {
    const offset = (y * size + x) * 3;
    pixels[offset] = rgb[0];
    pixels[offset + 1] = rgb[1];
    pixels[offset + 2] = rgb[2];
  };

  const inside = (rect, x, y) => {
    const fx = (x + 0.5) / size;
    const fy = (y + 0.5) / size;
    return fx >= rect.x0 && fx <= rect.x1 && fy >= rect.y0 && fy <= rect.y1;
  };

  for (let y = 0; y < size; y += 1) {
    const row = background(y, size);
    for (let x = 0; x < size; x += 1) {
      const inGlyph = inside(STEM, x, y) || inside(FOOT, x, y);
      px(x, y, inGlyph ? GLYPH : row);
    }
  }

  return pixels;
}

mkdirSync(outDir, { recursive: true });

for (const size of [192, 512]) {
  const file = resolve(outDir, `icon-${size}.png`);
  const png = encodePng(size, size, draw(size));
  writeFileSync(file, png);
  console.log(`wrote ${file} (${size}x${size}, ${png.length} bytes)`);
}
