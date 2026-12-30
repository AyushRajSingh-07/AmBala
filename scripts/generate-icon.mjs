import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/**
 * Generates a crisp 256x256 PNG and multi-size Windows ICO icon for AmBala
 * using only Node built-ins (no native dependencies required).
 */
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function renderIconRGBA(size) {
  const buf = Buffer.alloc(size * size * 4);
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const radius = size * 0.44;
  const corner = size * 0.22;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;

      // Rounded squircle mask
      const qx = Math.max(Math.abs(x - cx) - (radius - corner), 0);
      const qy = Math.max(Math.abs(y - cy) - (radius - corner), 0);
      const dist = Math.hypot(qx, qy) - corner;

      if (dist > 1.2) {
        buf[idx + 3] = 0;
        continue;
      }
      const alpha = Math.max(0, Math.min(1, 1.0 - dist / 1.2));

      // Indigo -> cyan diagonal gradient background
      const t = (x + y) / (2 * size);
      let r = Math.round(35 + t * 28);
      let g = Math.round(40 + t * 112);
      let b = Math.round(138 + t * 94);

      // Subtle inner dark core glow
      const ndx = (x - cx) / radius;
      const ndy = (y - cy) / radius;
      const radial = Math.hypot(ndx, ndy);
      if (radial < 0.78) {
        const mix = (0.78 - radial) / 0.78;
        r = Math.round(r * (1 - mix * 0.28) + 12 * (mix * 0.28));
        g = Math.round(g * (1 - mix * 0.28) + 18 * (mix * 0.28));
        b = Math.round(b * (1 - mix * 0.28) + 42 * (mix * 0.28));
      }

      // Crisp geometric "A" / compass spark emblem
      const nx = (x - cx) / (size * 0.34);
      const ny = (y - cy) / (size * 0.34);

      // Two legs of an A
      const legLeft = Math.abs(nx + (ny + 0.65) * 0.42);
      const legRight = Math.abs(nx - (ny + 0.65) * 0.42);
      const inY = ny >= -0.68 && ny <= 0.66;
      const onLegs = inY && (legLeft < 0.145 || legRight < 0.145);

      // Crossbar arc / wave
      const onBar = ny > 0.08 && ny < 0.24 && Math.abs(nx) < 0.42;

      // Top voice/AI dot
      const onDot = Math.hypot(nx, ny + 0.86) < 0.125;

      // Outer subtle border ring
      const onRing = dist > -size * 0.025 && dist <= 0;

      if (onLegs || onBar || onDot) {
        r = 244;
        g = 248;
        b = 255;
      } else if (onRing) {
        r = Math.min(255, r + 48);
        g = Math.min(255, g + 60);
        b = Math.min(255, b + 80);
      }

      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = Math.round(alpha * 255);
    }
  }
  return buf;
}

function encodePNG(size, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function encodeICO(pngEntries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // icon type
  header.writeUInt16LE(pngEntries.length, 4);

  const dirs = [];
  let offset = 6 + pngEntries.length * 16;

  for (const { size, data } of pngEntries) {
    const entry = Buffer.alloc(16);
    entry[0] = size === 256 ? 0 : size;
    entry[1] = size === 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirs.push(entry);
    offset += data.length;
  }

  return Buffer.concat([header, ...dirs, ...pngEntries.map((e) => e.data)]);
}

const buildDir = path.resolve(process.cwd(), 'build');
fs.mkdirSync(buildDir, { recursive: true });

const sizes = [16, 32, 48, 64, 128, 256];
const entries = sizes.map((size) => {
  const rgba = renderIconRGBA(size);
  return { size, data: encodePNG(size, rgba) };
});

fs.writeFileSync(path.join(buildDir, 'icon.png'), entries[entries.length - 1].data);
fs.writeFileSync(path.join(buildDir, 'icon.ico'), encodeICO(entries));
console.log('Generated build/icon.png and build/icon.ico');
