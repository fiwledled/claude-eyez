// Draws the Claude Eyez icon (an eye) procedurally and encodes it as PNG.
// No binary assets in the repo: the icon is reproducible from this file alone.
import { deflateSync } from 'node:zlib';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function mix(a, b, t) {
  return a.map((v, i) => Math.round(v + (b[i] - v) * t));
}

export function renderIconPng(size) {
  const SS = 4; // supersampling for smooth edges
  const bg = [109, 40, 217]; // violet
  const white = [255, 255, 255];
  const iris = [217, 119, 6]; // amber
  const pupil = [24, 24, 27];
  const raw = Buffer.alloc(size * (size * 4 + 1));

  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      let acc = [0, 0, 0, 0];
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = ((x + (sx + 0.5) / SS) / size) * 2 - 1;
          const v = ((y + (sy + 0.5) / SS) / size) * 2 - 1;
          // rounded square background
          const r = 0.32;
          const qx = Math.max(Math.abs(u) - (1 - r), 0);
          const qy = Math.max(Math.abs(v) - (1 - r), 0);
          if (Math.hypot(qx, qy) > r) continue;
          let color = bg;
          // eye shape: intersection of two circles (almond)
          const inEye = Math.hypot(u, v + 0.62) < 1.08 && Math.hypot(u, v - 0.62) < 1.08;
          if (inEye) {
            color = white;
            const d = Math.hypot(u, v);
            if (d < 0.36) color = iris;
            if (d < 0.17) color = pupil;
            if (Math.hypot(u + 0.08, v + 0.1) < 0.06) color = white; // highlight
          }
          acc = [acc[0] + color[0], acc[1] + color[1], acc[2] + color[2], acc[3] + 255];
        }
      }
      const n = SS * SS;
      const alpha = acc[3] / n;
      const px = alpha > 0 ? mix([0, 0, 0], [acc[0], acc[1], acc[2]].map((c) => c / (acc[3] / 255)), 1) : [0, 0, 0];
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = px[0];
      raw[o + 1] = px[1];
      raw[o + 2] = px[2];
      raw[o + 3] = Math.round(alpha);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
