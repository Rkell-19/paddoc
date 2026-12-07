'use strict';
// Reads which assets a mod overrides, from IoStore (.utoc) or legacy .pak indexes.
const fs = require('fs');

function reader(buf, pos = 0) {
  const need = n => { if (n < 0 || pos + n > buf.length) throw new Error('truncated index'); };
  const r = {
    get pos() { return pos; },
    seek(p) { pos = p; need(0); },
    skip(n) { need(n); pos += n; },
    u8() { need(1); return buf[pos++]; },
    u32() { need(4); const v = buf.readUInt32LE(pos); pos += 4; return v; },
    i32() { need(4); const v = buf.readInt32LE(pos); pos += 4; return v; },
    u64() { need(8); const v = Number(buf.readBigUInt64LE(pos)); pos += 8; return v; },
    bytes(n) { need(n); const v = buf.subarray(pos, pos + n); pos += n; return v; },
    fstring() {
      const len = r.i32();
      if (len === 0) return '';
      if (len > 0) return r.bytes(len).toString('latin1').replace(/\0$/, '');
      return r.bytes(-len * 2).toString('utf16le').replace(/\0$/, '');
    },
    count() { const n = r.u32(); if (n > buf.length) throw new Error('bad count'); return n; },
  };
  return r;
}

const NONE = 0xffffffff;
const UTOC_MAGIC = '-==--==--==--==-';

function readUtoc(file) {
  const buf = fs.readFileSync(file);
  if (buf.subarray(0, 16).toString('latin1') !== UTOC_MAGIC) throw new Error('not a utoc file');
  const r = reader(buf, 16);
  const version = r.u8(); r.skip(3);
  const headerSize = r.u32();
  const entries = r.u32();
  const blocks = r.u32();
  const blockSize = r.u32();
  const methodCount = r.u32();
  const methodLen = r.u32();
  r.u32(); // compression block size
  const dirSize = r.u32();
  r.u32(); // partition count
  r.skip(8 + 16); // container id, key guid
  const flags = r.u8(); r.skip(3);
  const seeds = r.u32();
  r.u64(); // partition size
  const noHash = r.u32();

  r.seek(headerSize);
  const chunkIds = [];
  const chunkTypes = [];
  for (let i = 0; i < entries; i++) {
    const id = r.bytes(12);
    chunkIds.push(id.toString('hex'));
    chunkTypes.push(id[11]);
  }
  r.skip(entries * 10);
  if (version >= 4) r.skip(seeds * 4);
  if (version >= 5) r.skip(noHash * 4);
  r.skip(blocks * blockSize);
  r.skip(methodCount * methodLen);
  if (flags & 4) { const hashSize = r.i32(); r.skip(hashSize * 2 + blocks * 20); }

  const names = new Map(); // chunk index -> path
  if ((flags & 8) && !(flags & 2) && dirSize) {
    const d = reader(r.bytes(dirSize));
    const mount = d.fstring();
    const dirs = Array.from({ length: d.count() }, () => ({ name: d.u32(), child: d.u32(), sib: d.u32(), file: d.u32() }));
    const files = Array.from({ length: d.count() }, () => ({ name: d.u32(), next: d.u32(), data: d.u32() }));
    const strings = Array.from({ length: d.count() }, () => d.fstring());
    const stack = dirs.length ? [[0, mount]] : [];
    let guard = 0;
    while (stack.length) {
      const [idx, prefix] = stack.pop();
      const dir = dirs[idx];
      if (!dir || ++guard > dirs.length + 1) break;
      const here = dir.name === NONE ? prefix : prefix + strings[dir.name] + '/';
      let seen = 0;
      for (let f = dir.file; f !== NONE && files[f] && seen++ <= files.length; f = files[f].next) {
        names.set(files[f].data, here + strings[files[f].name]);
      }
      seen = 0;
      for (let c = dir.child; c !== NONE && dirs[c] && seen++ <= dirs.length; c = dirs[c].sib) stack.push([c, here]);
    }
  }
  // The container header chunk is unique to each mod and is not a real override.
  const headerTypes = version >= 5 ? [6] : [10];
  const assets = [];
  chunkIds.forEach((id, i) => {
    if (!names.has(i) && headerTypes.includes(chunkTypes[i])) return;
    assets.push({ key: 'chunk:' + id, name: names.get(i) || null });
  });
  return assets;
}

const PAK_MAGIC = 0x5a6f12e1;

function readPak(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const read = (off, len) => {
      if (off < 0 || len < 0 || off + len > size || len > 64 * 1024 * 1024) throw new Error('bad pak offsets');
      const b = Buffer.alloc(len);
      fs.readSync(fd, b, 0, len, off);
      return b;
    };
    const tail = read(Math.max(0, size - 256), Math.min(256, size));
    let at = -1;
    for (let i = tail.length - 44; i >= 0; i--) if (tail.readUInt32LE(i) === PAK_MAGIC) { at = i; break; }
    if (at < 1) throw new Error('not a pak file');
    const encrypted = tail[at - 1] === 1;
    const f = reader(tail, at + 4);
    const version = f.u32();
    const indexOffset = f.u64();
    const indexSize = f.u64();
    if (encrypted) throw new Error('encrypted index');
    if (version < 10) throw new Error('unsupported pak version ' + version);
    const r = reader(read(indexOffset, indexSize));
    const mount = r.fstring();
    r.u32(); // entry count
    r.u64(); // path hash seed
    if (r.u32()) r.skip(8 + 8 + 20); // path hash index
    if (!r.u32()) throw new Error('no directory index');
    const off = r.u64(), len = r.u64();
    const d = reader(read(off, len));
    const assets = [];
    for (let i = d.count(); i > 0; i--) {
      const dir = d.fstring();
      for (let j = d.count(); j > 0; j--) {
        const name = d.fstring(); d.i32();
        const full = (mount + dir.replace(/^\//, '') + name).replace(/^(\.\.\/)+/, '');
        assets.push({ key: 'path:' + full.toLowerCase(), name: full });
      }
    }
    return assets;
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { readUtoc, readPak };
