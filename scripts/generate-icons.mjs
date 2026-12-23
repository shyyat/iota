import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const iconsDir = path.resolve(__dirname, '..', 'packages', 'extension', 'public', 'icons');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function roundedRectDist(px, py, size, radius) {
  const cx = Math.abs(px - (size - 1) / 2);
  const cy = Math.abs(py - (size - 1) / 2);
  const half = size / 2 - radius;
  const dx = Math.max(cx - half, 0);
  const dy = Math.max(cy - half, 0);
  return Math.hypot(dx, dy) - radius;
}

function renderIotaIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const radius = size * 0.22;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      const samples = 4;

      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const px = x + (sx + 0.5) / samples - 0.5;
          const py = y + (sy + 0.5) / samples - 0.5;
          const nx = (px + 0.5) / size;
          const ny = (py + 0.5) / size;

          const bgDist = roundedRectDist(px, py, size, radius);
          if (bgDist > 0) {
            continue;
          }

          // Deep indigo-to-teal gradient background
          let r = 20 + (1 - ny) * 18 + nx * 16;
          let g = 34 + ny * 32 + nx * 24;
          let b = 96 + (1 - nx) * 48 + ny * 26;

          // Stylized Iota (ι): cyan dot + smooth continuous stem curving into a clean tail
          const dotDist = Math.hypot(nx - 0.45, ny - 0.255) - 0.082;
          const stemDist =
            ny >= 0.40 && ny <= 0.65 ? Math.abs(nx - 0.45) - 0.068 : 1;
          const arcDist =
            ny >= 0.65
              ? Math.abs(Math.hypot(nx - 0.585, ny - 0.65) - 0.135) - 0.068
              : 1;
          const capDist = Math.hypot(nx - 0.72, ny - 0.65) - 0.068;

          if (dotDist <= 0) {
            r = 103;
            g = 232;
            b = 249;
          } else if (stemDist <= 0 || arcDist <= 0 || capDist <= 0) {
            r = 248;
            g = 250;
            b = 252;
          }

          rSum += r;
          gSum += g;
          bSum += b;
          aSum += 255;
        }
      }

      const n = samples * samples;
      const idx = (y * size + x) * 4;
      rgba[idx] = Math.round(rSum / n);
      rgba[idx + 1] = Math.round(gSum / n);
      rgba[idx + 2] = Math.round(bSum / n);
      rgba[idx + 3] = Math.round(aSum / n);
    }
  }

  return encodePng(size, size, rgba);
}

async function main() {
  await fs.mkdir(iconsDir, { recursive: true });
  for (const size of [16, 32, 48, 128]) {
    const png = renderIotaIcon(size);
    await fs.writeFile(path.join(iconsDir, `icon${size}.png`), png);
  }
  console.log(`Generated Iota icons in ${iconsDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
