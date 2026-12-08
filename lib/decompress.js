// LZO1X (older Procreate .chunk tiles) and Apple "bv41" LZ4 block streams (newer .lz4 tiles).
// Both are bounds-checked: corrupt input throws DecompressError, never reads or writes out of range.

export class DecompressError extends Error {}
const bad = (m) => { throw new DecompressError(m); };

/** LZO1X-1 decompression into a buffer of exactly outLen bytes (the tile size). */
export function lzo1xDecompress(src, outLen) {
  const out = new Uint8Array(outLen);
  const n = src.length;
  let ip = 0, op = 0, t = 0, m = 0;
  const need = (k) => { if (ip + k > n) bad('lzo: input overrun'); };
  const lits = (k) => {
    need(k); if (op + k > outLen) bad('lzo: output overrun');
    out.set(src.subarray(ip, ip + k), op); ip += k; op += k;
  };
  const copy = (from, k) => {
    if (from < 0) bad('lzo: lookbehind overrun');
    if (op + k > outLen) bad('lzo: output overrun');
    for (let i = 0; i < k; i++) out[op++] = out[from++];
  };
  const zeros = (base) => { let v = 0; need(1); while (src[ip] === 0) { v += 255; ip++; need(1); if (v > 1 << 26) bad('lzo: bad run'); } return v + base + src[ip++]; };

  // state: 0 = read instruction; 1 = after literal run (first_literal_run); 2 = match with t in hand
  let state = 0;
  need(1);
  if (src[0] > 17) {
    t = src[ip++] - 17;
    if (t < 4) { lits(t); need(1); t = src[ip++]; state = 2; }
    else { lits(t); state = 1; }
  }
  for (;;) {
    if (state === 0) {
      need(1); t = src[ip++];
      if (t >= 16) { state = 2; continue; }
      if (t === 0) t = zeros(15);
      lits(t + 3);
      state = 1;
      continue;
    }
    if (state === 1) {
      need(1); t = src[ip++];
      if (t >= 16) { state = 2; continue; }
      need(1);
      m = op - (1 + 0x0800) - (t >> 2) - (src[ip++] << 2);
      copy(m, 3);
    } else {
      if (t >= 64) {
        need(1);
        m = op - 1 - ((t >> 2) & 7) - (src[ip++] << 3);
        copy(m, (t >> 5) + 1);
      } else if (t >= 32) {
        t &= 31; if (t === 0) t = zeros(31);
        need(2);
        m = op - 1 - ((src[ip] | (src[ip + 1] << 8)) >> 2); ip += 2;
        copy(m, t + 2);
      } else if (t >= 16) {
        m = op - ((t & 8) << 11);
        t &= 7; if (t === 0) t = zeros(7);
        need(2);
        m -= (src[ip] | (src[ip + 1] << 8)) >> 2; ip += 2;
        if (m === op) { // end of stream
          if (op !== outLen) bad(`lzo: short output ${op}/${outLen}`);
          return out;
        }
        m -= 0x4000;
        copy(m, t + 2);
      } else {
        need(1);
        m = op - 1 - (t >> 2) - (src[ip++] << 2);
        copy(m, 2);
      }
    }
    // match_done
    t = src[ip - 2] & 3;
    if (t === 0) { state = 0; continue; }
    lits(t);
    need(1); t = src[ip++];
    state = 2;
  }
}

/** One raw LZ4 block, decoded into out[op..op+size), matches may reach back into out[0..op). Returns new op. */
function lz4Block(src, out, op, size) {
  const end = op + size, n = src.length;
  let ip = 0;
  while (ip < n) {
    const token = src[ip++];
    let len = token >> 4;
    if (len === 15) { let b; do { if (ip >= n) bad('lz4: input overrun'); b = src[ip++]; len += b; } while (b === 255); }
    if (ip + len > n || op + len > end) bad('lz4: literal overrun');
    out.set(src.subarray(ip, ip + len), op); ip += len; op += len;
    if (ip >= n) break; // last sequence has literals only
    if (ip + 2 > n) bad('lz4: input overrun');
    const off = src[ip] | (src[ip + 1] << 8); ip += 2;
    if (off === 0 || off > op) bad('lz4: bad offset');
    let ml = token & 15;
    if (ml === 15) { let b; do { if (ip >= n) bad('lz4: input overrun'); b = src[ip++]; ml += b; } while (b === 255); }
    ml += 4;
    if (op + ml > end) bad('lz4: match overrun');
    let from = op - off;
    for (let i = 0; i < ml; i++) out[op++] = out[from++];
  }
  if (op !== end) bad(`lz4: block size mismatch`);
  return op;
}

/** Apple Compression LZ4 stream: bv41 (compressed) / bv4- (raw) blocks until bv4$. */
export function appleLz4Decompress(src, expectedLen) {
  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  let total = 0;
  // first pass: sizes
  for (let p = 0; ;) {
    if (p + 4 > src.length) bad('lz4: missing end mark');
    const magic = dv.getUint32(p, false);
    if (magic === 0x62763424) break; // bv4$
    if (magic !== 0x62763431 && magic !== 0x6276342d) bad('lz4: bad block magic');
    if (p + 12 > src.length) bad('lz4: truncated header');
    const dec = dv.getUint32(p + 4, true);
    const enc = dv.getUint32(p + 8, true); // bv4- carries both sizes too (equal), like Silicate reads it
    if (magic === 0x6276342d && enc !== dec) bad('lz4: bad raw block');
    const hdr = 12;
    if (p + hdr + enc > src.length) bad('lz4: truncated block');
    total += dec; p += hdr + enc;
    if (total > 1 << 28) bad('lz4: too large');
  }
  if (expectedLen != null && total !== expectedLen) bad(`lz4: size ${total} != ${expectedLen}`);
  const out = new Uint8Array(total);
  let op = 0;
  for (let p = 0; ;) {
    const magic = dv.getUint32(p, false);
    if (magic === 0x62763424) break;
    const dec = dv.getUint32(p + 4, true);
    if (magic === 0x62763431) {
      const enc = dv.getUint32(p + 8, true);
      op = lz4Block(src.subarray(p + 12, p + 12 + enc), out, op, dec);
      p += 12 + enc;
    } else {
      out.set(src.subarray(p + 12, p + 12 + dec), op); op += dec; p += 12 + dec;
    }
  }
  return out;
}
