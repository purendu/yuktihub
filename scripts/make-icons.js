// Generates simple PNG app icons (no dependencies). Run: node scripts/make-icons.js
const zlib = require('zlib'), fs = require('fs');
function crc(b) { let c, t = crc.t || (crc.t = Array.from({ length: 256 }, (_, n) => { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; })); c = ~0; for (const x of b) c = t[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; }
function chunk(type, data) { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); }
function png(size, maskable) {
  const px = Buffer.alloc(size * size * 4), set = (x, y, c) => { const i = (y * size + x) * 4; px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255; };
  const pad = maskable ? 0.22 : 0.12, s = size * (1 - 2 * pad), o = size * pad;
  const rect = (x0, y0, x1, y1, c) => { for (let y = Math.floor(o + y0 * s); y < o + y1 * s; y++) for (let x = Math.floor(o + x0 * s); x < o + x1 * s; x++) set(x, y, c); };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) set(x, y, [13, 17, 23]);
  const G = [38, 166, 154], R = [239, 83, 80];
  [[.08, .55, .28, .9, .3, .05, G], [.38, .2, .58, .65, .1, .2, R], [.68, .1, .88, .5, .0, .0, G]].forEach(([x0, y0, x1, y1, , , c], i) => {
    const mid = (x0 + x1) / 2; rect(mid - .015, y0 - .08, mid + .015, y1 + .08, c); rect(x0, y0, x1, y1, c); });
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
fs.mkdirSync('public/icons', { recursive: true });
fs.writeFileSync('public/icons/icon-192.png', png(192)); fs.writeFileSync('public/icons/icon-512.png', png(512));
fs.writeFileSync('public/icons/maskable-512.png', png(512, true));
