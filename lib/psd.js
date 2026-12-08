// Minimal layered PSD writer (8-bit RGB, PackBits). Layers with names (Unicode), opacity, visibility, blend mode,
// clipping, transparency lock, user masks and groups. Output is a Blob built from parts (no giant buffer).

const enc = new TextEncoder();

class Buf {
  constructor() { this.parts = []; this.cur = new Uint8Array(4096); this.n = 0; this.size = 0; }
  ensure(k) {
    if (this.n + k <= this.cur.length) return;
    this.flush();
    if (k > this.cur.length) this.cur = new Uint8Array(k);
  }
  flush() { if (this.n) { this.parts.push(this.cur.slice(0, this.n)); this.n = 0; } }
  u8(v) { this.ensure(1); this.cur[this.n++] = v & 255; this.size++; return this; }
  u16(v) { this.ensure(2); this.cur[this.n++] = (v >> 8) & 255; this.cur[this.n++] = v & 255; this.size += 2; return this; }
  i16(v) { return this.u16(v & 0xffff); }
  u32(v) { this.ensure(4); const c = this.cur; let n = this.n; c[n++] = (v >>> 24) & 255; c[n++] = (v >>> 16) & 255; c[n++] = (v >>> 8) & 255; c[n++] = v & 255; this.n = n; this.size += 4; return this; }
  i32(v) { return this.u32(v >>> 0); }
  str(s) { for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i)); return this; }
  bytes(b) { this.flush(); this.parts.push(b); this.size += b.length; return this; }
  pad(mult) { while (this.size % mult) this.u8(0); return this; }
  done() { this.flush(); return this.parts; }
}

/** PackBits one row. Returns Uint8Array. */
export function packBits(row) {
  const n = row.length, out = new Uint8Array(n + Math.ceil(n / 128) + 2);
  let o = 0, i = 0;
  while (i < n) {
    let run = 1;
    while (i + run < n && run < 128 && row[i + run] === row[i]) run++;
    if (run >= 3 || (run === 2 && i + 2 >= n)) {
      out[o++] = 257 - run; out[o++] = row[i]; i += run;
      continue;
    }
    // literal span until a run of 3 starts
    let j = i;
    while (j < n && j - i < 128) {
      if (j + 2 < n && row[j] === row[j + 1] && row[j] === row[j + 2]) break;
      j++;
    }
    if (j === i) j = i + 1;
    out[o++] = j - i - 1;
    for (let k = i; k < j; k++) out[o++] = row[k];
    i = j;
  }
  return out.subarray(0, o);
}

/** Encode one channel plane (w*h bytes picked from src with stride/offset) as RLE: [u16 compression][counts][rows]. */
function rleChannel(src, srcW, x0, y0, w, h, ch, off) {
  const counts = new Uint8Array(2 + 2 * h);
  counts[1] = 1; // compression 1 = RLE
  const rows = [];
  const row = new Uint8Array(w);
  let total = counts.length;
  for (let y = 0; y < h; y++) {
    let p = ((y0 + y) * srcW + x0) * ch + off;
    for (let x = 0; x < w; x++, p += ch) row[x] = src[p];
    const r = packBits(row);
    counts[2 + 2 * y] = r.length >> 8; counts[3 + 2 * y] = r.length & 255;
    rows.push(r.slice()); total += r.length;
  }
  const one = new Uint8Array(total);
  one.set(counts, 0);
  let o = counts.length;
  for (const r of rows) { one.set(r, o); o += r.length; }
  return { parts: [one], length: total };
}

const pascal = (b, name, mult) => {
  const raw = Array.from(name).map((c) => (c.charCodeAt(0) < 128 ? c : '?')).join('').slice(0, 255);
  b.u8(raw.length).str(raw);
  const len = 1 + raw.length;
  for (let i = len; i % mult; i++) b.u8(0);
};

function unicodeName(b, name) {
  const s = String(name).slice(0, 255);
  const body = 4 + s.length * 2;
  b.str('8BIMluni').u32(body + (body % 4 ? 4 - (body % 4) : 0)).u32(s.length);
  for (let i = 0; i < s.length; i++) b.u16(s.charCodeAt(i));
  for (let i = body; i % 4; i++) b.u8(0);
}

/**
 * records: bottom-to-top list of
 *  {type:'layer', name, opacity(0-1), hidden, blend:'norm', clipped, alphaLocked, rgba, bounds:{x0,y0,x1,y1}|null,
 *   mask?: {gray, bounds, disabled, defaultColor}}
 *  {type:'groupEnd'} | {type:'group', name, opacity, hidden, collapsed}
 * merged: RGBA width*height (alpha ignored, already flattened). icc: Uint8Array|null, dpi: number|null.
 * Records with rgba are encoded at once and their pixels dropped, so callers can stream them.
 */
export class PsdWriter {
  constructor(width, height) {
    if (width > 30000 || height > 30000) throw new Error('PSD files are limited to 30000 × 30000 pixels');
    this.w = width; this.h = height; this.recs = [];
  }
  add(r) {
    const rec = { ...r };
    if (r.type === 'layer') {
      const bd = r.bounds;
      const [x0, y0, x1, y1] = bd ? [bd.x0, bd.y0, bd.x1, bd.y1] : [0, 0, 0, 0];
      rec.rect = [y0, x0, y1, x1];
      const w = x1 - x0, h = y1 - y0;
      rec.channels = [-1, 0, 1, 2].map((id) => {
        const off = id < 0 ? 3 : id;
        const c = w && h ? rleChannel(r.rgba, this.w, x0, y0, w, h, 4, off) : { parts: [new Uint8Array(2)], length: 2 };
        return { id, ...c };
      });
      if (r.mask && r.mask.bounds) {
        const m = r.mask.bounds;
        rec.maskRect = [m.y0, m.x0, m.y1, m.x1];
        rec.channels.push({ id: -2, ...rleChannel(r.mask.gray, this.w, m.x0, m.y0, m.x1 - m.x0, m.y1 - m.y0, 1, 0) });
      }
      delete rec.rgba; delete rec.mask;
      rec.maskInfo = r.mask && r.mask.bounds ? { defaultColor: r.mask.defaultColor ?? 255, disabled: !!r.mask.disabled } : null;
    } else {
      rec.channels = [-1, 0, 1, 2].map((id) => ({ id, parts: [new Uint8Array(2)], length: 2 }));
      rec.rect = [0, 0, 0, 0];
    }
    this.recs.push(rec);
  }
  finish(merged, { icc = null, dpi = null } = {}) {
    const { w: W, h: H } = this;
    const head = new Buf();
    head.str('8BPS').u16(1).u32(0).u16(0).u16(3).u32(H).u32(W).u16(8).u16(3);
    head.u32(0); // color mode data
    // image resources
    const res = new Buf();
    if (dpi && dpi > 0) {
      const fx = Math.round(dpi * 65536);
      res.str('8BIM').u16(1005).u16(0).u32(16).u32(fx).u16(1).u16(1).u32(fx).u16(1).u16(1);
    }
    if (icc && icc.length) {
      res.str('8BIM').u16(1039).u16(0).u32(icc.length).bytes(icc);
      if (icc.length % 2) res.u8(0);
    }
    const resParts = res.done();
    head.u32(res.size);
    const parts = head.done().concat(resParts);

    // layer info
    const li = new Buf();
    li.i16(this.recs.length);
    for (const r of this.recs) {
      li.i32(r.rect[0]).i32(r.rect[1]).i32(r.rect[2]).i32(r.rect[3]);
      li.u16(r.channels.length);
      for (const c of r.channels) li.i16(c.id).u32(c.length);
      const isGroup = r.type === 'group', isEnd = r.type === 'groupEnd';
      li.str('8BIM').str(isGroup ? 'pass' : isEnd ? 'norm' : r.blend || 'norm');
      li.u8(Math.round((isEnd ? 1 : r.opacity ?? 1) * 255));
      li.u8(r.clipped ? 1 : 0);
      let flags = 0;
      if (r.alphaLocked) flags |= 1;
      if (r.hidden) flags |= 2;
      if (isGroup || isEnd) flags |= 8 | 16; // bit 3: bit 4 valid; bit 4: pixel data irrelevant
      li.u8(flags).u8(0);
      const ex = new Buf();
      if (r.maskInfo) {
        ex.u32(20).i32(r.maskRect[0]).i32(r.maskRect[1]).i32(r.maskRect[2]).i32(r.maskRect[3]);
        ex.u8(r.maskInfo.defaultColor).u8(r.maskInfo.disabled ? 2 : 0).u16(0);
      } else ex.u32(0);
      ex.u32(0); // blending ranges
      const name = isEnd ? '</Layer group>' : r.name || 'Layer';
      pascal(ex, name, 4);
      unicodeName(ex, name);
      if (isGroup || isEnd) {
        ex.str('8BIMlsct').u32(12).u32(isEnd ? 3 : r.collapsed ? 2 : 1).str('8BIM').str('pass');
      }
      const exParts = ex.done();
      li.u32(ex.size);
      for (const p of exParts) li.bytes(p);
    }
    for (const r of this.recs) for (const c of r.channels) for (const p of c.parts) li.bytes(p);
    if (li.size % 2) li.u8(0);
    const liParts = li.done();
    const lmLen = 4 + li.size + 4;
    const lm = new Buf();
    lm.u32(lmLen).u32(li.size);
    for (const p of lm.done().concat(liParts)) parts.push(p);
    const gm = new Buf(); gm.u32(0); parts.push(...gm.done());

    // merged image: RLE, counts for all channels first
    const mc = new Buf(); mc.u16(1);
    const rows = [];
    for (let c = 0; c < 3; c++) {
      const row = new Uint8Array(W);
      for (let y = 0; y < H; y++) {
        for (let x = 0, p = y * W * 4 + c; x < W; x++, p += 4) row[x] = merged[p];
        const r = packBits(row).slice();
        mc.u16(r.length); rows.push(r);
      }
    }
    for (const p of mc.done().concat(rows)) parts.push(p);
    return new Blob(parts, { type: 'image/vnd.adobe.photoshop' });
  }
}
