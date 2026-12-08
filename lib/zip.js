// Minimal ZIP reader/writer for the browser and Node 20 (Blob, DecompressionStream).
// Reader: central directory, zip64, stored + deflate. Writer: stored only, zip64, extended timestamps,
// output is a lazy Blob (file data stays as slices of the input files).

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32Update(crc, bytes) {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export async function crc32Blob(blob) {
  let crc = 0;
  const reader = blob.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return crc;
    crc = crc32Update(crc, value);
  }
}

const u8 = async (blob, start, end) => new Uint8Array(await blob.slice(start, end).arrayBuffer());

/** List entries of a zip Blob: [{name, method, compSize, size, localOffset, crc}] */
export async function readZipDirectory(blob) {
  const tailLen = Math.min(blob.size, 65557 + 20);
  const tail = await u8(blob, blob.size - tailLen, blob.size);
  const dv = new DataView(tail.buffer);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('not a zip file (no end record)');
  let count = dv.getUint16(eocd + 10, true);
  let cdSize = dv.getUint32(eocd + 12, true);
  let cdOff = dv.getUint32(eocd + 16, true);
  if ((cdOff === 0xffffffff || count === 0xffff || cdSize === 0xffffffff) && eocd >= 20 &&
      dv.getUint32(eocd - 20, true) === 0x07064b50) {
    const z64Off = Number(dv.getBigUint64(eocd - 20 + 8, true));
    const z = new DataView((await u8(blob, z64Off, z64Off + 56)).buffer);
    if (z.getUint32(0, true) !== 0x06064b50) throw new Error('bad zip64 end record');
    count = Number(z.getBigUint64(32, true));
    cdSize = Number(z.getBigUint64(40, true));
    cdOff = Number(z.getBigUint64(48, true));
  }
  const cd = await u8(blob, cdOff, cdOff + cdSize);
  const c = new DataView(cd.buffer);
  const dec = new TextDecoder();
  const out = [];
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (c.getUint32(p, true) !== 0x02014b50) throw new Error('bad central directory');
    const method = c.getUint16(p + 10, true);
    const crc = c.getUint32(p + 16, true);
    let compSize = c.getUint32(p + 20, true);
    let size = c.getUint32(p + 24, true);
    const nameLen = c.getUint16(p + 28, true), extraLen = c.getUint16(p + 30, true), commLen = c.getUint16(p + 32, true);
    let localOffset = c.getUint32(p + 42, true);
    const name = dec.decode(cd.subarray(p + 46, p + 46 + nameLen));
    let e = p + 46 + nameLen;
    const eEnd = e + extraLen;
    while (e + 4 <= eEnd) {
      const id = c.getUint16(e, true), len = c.getUint16(e + 2, true);
      if (id === 1) {
        let q = e + 4;
        if (size === 0xffffffff) { size = Number(c.getBigUint64(q, true)); q += 8; }
        if (compSize === 0xffffffff) { compSize = Number(c.getBigUint64(q, true)); q += 8; }
        if (localOffset === 0xffffffff) { localOffset = Number(c.getBigUint64(q, true)); q += 8; }
      }
      e += 4 + len;
    }
    if (!name.endsWith('/')) out.push({ name, method, compSize, size, localOffset, crc });
    p = eEnd + commLen;
  }
  return out;
}

/** Blob with the uncompressed content of an entry. */
export async function entryBlob(zipBlob, entry) {
  const h = new DataView((await u8(zipBlob, entry.localOffset, entry.localOffset + 30)).buffer);
  if (h.getUint32(0, true) !== 0x04034b50) throw new Error('bad local header: ' + entry.name);
  const start = entry.localOffset + 30 + h.getUint16(26, true) + h.getUint16(28, true);
  const data = zipBlob.slice(start, start + entry.compSize);
  if (entry.method === 0) return data;
  if (entry.method === 8) return await new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
  throw new Error(`unsupported compression ${entry.method}: ${entry.name}`);
}

function dosTime(d) {
  const y = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/**
 * Build a stored (uncompressed) zip. files: [{name, blob, date?: Date}]. Returns a lazy Blob.
 * onProgress(doneBytes, totalBytes) is called while CRCs are computed.
 */
export async function writeZip(files, onProgress) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  const total = files.reduce((s, f) => s + f.blob.size, 0);
  let done = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const size = f.blob.size;
    const crc = await crc32Blob(f.blob);
    done += size; onProgress?.(done, total);
    const d = f.date || new Date();
    const { time, date } = dosTime(d);
    const unix = Math.max(0, Math.min(0xffffffff, Math.floor(d.getTime() / 1000)));
    const big = size >= 0xffffffff || offset >= 0xffffffff;
    // local header: zip64 extra (sizes) when large + extended timestamp
    const z64Local = size >= 0xffffffff ? 20 : 0;
    const local = new Uint8Array(30 + name.length + z64Local + 9);
    const l = new DataView(local.buffer);
    l.setUint32(0, 0x04034b50, true); l.setUint16(4, z64Local ? 45 : 20, true); l.setUint16(6, 0x0800, true);
    l.setUint16(8, 0, true); l.setUint16(10, time, true); l.setUint16(12, date, true); l.setUint32(14, crc, true);
    l.setUint32(18, z64Local ? 0xffffffff : size, true); l.setUint32(22, z64Local ? 0xffffffff : size, true);
    l.setUint16(26, name.length, true); l.setUint16(28, z64Local + 9, true);
    local.set(name, 30);
    let q = 30 + name.length;
    if (z64Local) { l.setUint16(q, 1, true); l.setUint16(q + 2, 16, true); l.setBigUint64(q + 4, BigInt(size), true); l.setBigUint64(q + 12, BigInt(size), true); q += 20; }
    l.setUint16(q, 0x5455, true); l.setUint16(q + 2, 5, true); l.setUint8(q + 4, 1); l.setUint32(q + 5, unix, true);
    parts.push(local, f.blob);
    // central entry
    const needSize = size >= 0xffffffff, needOff = offset >= 0xffffffff;
    const z64Len = big ? 4 + (needSize ? 16 : 0) + (needOff ? 8 : 0) : 0;
    const cen = new Uint8Array(46 + name.length + z64Len + 9);
    const c = new DataView(cen.buffer);
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 0x0314, true); c.setUint16(6, big ? 45 : 20, true);
    c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true); c.setUint16(12, time, true); c.setUint16(14, date, true);
    c.setUint32(16, crc, true); c.setUint32(20, needSize ? 0xffffffff : size, true); c.setUint32(24, needSize ? 0xffffffff : size, true);
    c.setUint16(28, name.length, true); c.setUint16(30, z64Len + 9, true);
    c.setUint32(38, (0o100644 << 16) >>> 0, true);
    c.setUint32(42, needOff ? 0xffffffff : offset, true);
    cen.set(name, 46);
    q = 46 + name.length;
    if (big) {
      c.setUint16(q, 1, true); c.setUint16(q + 2, z64Len - 4, true); q += 4;
      if (needSize) { c.setBigUint64(q, BigInt(size), true); c.setBigUint64(q + 8, BigInt(size), true); q += 16; }
      if (needOff) { c.setBigUint64(q, BigInt(offset), true); q += 8; }
    }
    c.setUint16(q, 0x5455, true); c.setUint16(q + 2, 5, true); c.setUint8(q + 4, 1); c.setUint32(q + 5, unix, true);
    central.push(cen);
    offset += local.length + size;
  }
  const cdStart = offset;
  const cdSize = central.reduce((s, x) => s + x.length, 0);
  const n = files.length;
  const tail = [];
  const need64 = cdStart + cdSize >= 0xffffffff || n >= 0xffff;
  if (need64) {
    const z = new Uint8Array(56 + 20); const v = new DataView(z.buffer);
    v.setUint32(0, 0x06064b50, true); v.setBigUint64(4, 44n, true); v.setUint16(12, 45, true); v.setUint16(14, 45, true);
    v.setBigUint64(24, BigInt(n), true); v.setBigUint64(32, BigInt(n), true);
    v.setBigUint64(40, BigInt(cdSize), true); v.setBigUint64(48, BigInt(cdStart), true);
    v.setUint32(56, 0x07064b50, true); v.setBigUint64(64, BigInt(cdStart + cdSize), true); v.setUint32(72, 1, true);
    tail.push(z);
  }
  const e = new Uint8Array(22); const ev = new DataView(e.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, need64 ? 0xffff : n, true); ev.setUint16(10, need64 ? 0xffff : n, true);
  ev.setUint32(12, need64 ? 0xffffffff : cdSize, true); ev.setUint32(16, need64 ? 0xffffffff : cdStart, true);
  tail.push(e);
  return new Blob([...parts, ...central, ...tail], { type: 'application/zip' });
}
