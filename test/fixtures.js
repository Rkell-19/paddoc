'use strict';
// Minimal synthetic containers that follow the Unreal Engine layouts.
const u32 = v => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
const u64 = v => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const str = s => Buffer.concat([u32(s.length + 1), Buffer.from(s + '\0')]);
const arr = items => Buffer.concat([u32(items.length), ...items]);
const NONE = 0xffffffff;

exports.utoc = (names, containerId) => {
  const chunk = (seed, type) => { const b = Buffer.alloc(12); b.write(seed.slice(0, 8)); b[11] = type; return b; };
  const ids = [...names.map(n => chunk(n, 2)), chunk('hdr' + containerId, 6)];
  const strings = ['Game', ...names];
  const dirs = [[NONE, 1, NONE, NONE], [0, NONE, NONE, 0]].map(d => Buffer.concat(d.map(u32)));
  const files = names.map((_, i) => Buffer.concat([u32(i + 1), u32(i + 1 < names.length ? i + 1 : NONE), u32(i)]));
  const index = Buffer.concat([str('../../../'), arr(dirs), arr(files), arr(strings.map(str))]);
  const h = Buffer.alloc(144);
  h.write('-==--==--==--==-');
  h[16] = 5;
  [[20, 144], [24, ids.length], [28, 0], [32, 12], [36, 0], [40, 32], [48, index.length]].forEach(([o, v]) => h.writeUInt32LE(v, o));
  h[80] = 8; // indexed
  return Buffer.concat([h, ...ids, Buffer.alloc(ids.length * 10), index]);
};

exports.pak = names => {
  const data = Buffer.from('DATA');
  const full = arr([Buffer.concat([str('Game/'), arr(names.map(n => Buffer.concat([str(n), u32(0)])))])]);
  const primaryLen = str('../../../').length + 4 + 8 + 4 + 4 + 8 + 8 + 20 + 4;
  const primary = Buffer.concat([str('../../../'), u32(names.length), u64(0), u32(0), u32(1),
    u64(data.length + primaryLen), u64(full.length), Buffer.alloc(20), u32(0)]);
  const footer = Buffer.concat([Buffer.alloc(16), Buffer.from([0]), u32(0x5a6f12e1), u32(11), u64(data.length), u64(primary.length), Buffer.alloc(20 + 160)]);
  return Buffer.concat([data, primary, full, footer]);
};
