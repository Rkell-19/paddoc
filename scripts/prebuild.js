// Draws build/icon.png (512x512) so no binary file needs to live in the repo.
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const N = 512, TEAL = [0, 184, 169], BG = [16, 18, 22];
// Signed distance to a rounded rectangle: negative inside.
const rr = (x, y, x0, y0, w, h, r) => {
  const dx = Math.abs(x - (x0 + w / 2)) - (w / 2 - r), dy = Math.abs(y - (y0 + h / 2)) - (h / 2 - r);
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
};
const cover = d => Math.min(1, Math.max(0, 0.5 - d));
const layers = [ // [color, shape distance fn]
  [BG, (x, y) => rr(x, y, 0, 0, N, N, 100)],
  [TEAL, (x, y) => Math.max(rr(x, y, 14, 14, N - 28, N - 28, 88), -rr(x, y, 23, 23, N - 46, N - 46, 79))],
  [TEAL, (x, y) => rr(x, y, 60, 150, 75, 22, 11)],
  [TEAL, (x, y) => rr(x, y, 60, 225, 55, 22, 11)],
  [TEAL, (x, y) => rr(x, y, 60, 300, 75, 22, 11)],
  [TEAL, (x, y) => Math.min(rr(x, y, 165, 105, 70, 310, 20), rr(x, y, 165, 105, 215, 215, 100), rr(x, y, 190, 105, 60, 60, 0))],
  [BG, (x, y) => Math.min(rr(x, y, 235, 165, 80, 95, 30), rr(x, y, 235, 165, 40, 95, 0))],
];
const raw = Buffer.alloc(N * (N * 4 + 1));
for (let y = 0; y < N; y++) {
  raw[y * (N * 4 + 1)] = 0;
  for (let x = 0; x < N; x++) {
    let c = [0, 0, 0], a = 0;
    layers.forEach(([col, f], i) => {
      const k = cover(f(x + 0.5, y + 0.5));
      if (i === 0) { c = [...col]; a = k; return; }
      c = c.map((v, j) => v * (1 - k) + col[j] * k);
    });
    const o = y * (N * 4 + 1) + 1 + x * 4;
    raw[o] = c[0]; raw[o + 1] = c[1]; raw[o + 2] = c[2]; raw[o + 3] = Math.round(a * 255);
  }
}
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = b => { let c = 0xffffffff; for (const v of b) c = crcTable[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, sum]);
};
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
fs.mkdirSync(path.join(__dirname, '..', 'build'), { recursive: true });
fs.writeFileSync(path.join(__dirname, '..', 'build', 'icon.png'), png);
