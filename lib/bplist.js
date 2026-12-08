// Binary property list (bplist00) reader + NSKeyedArchiver helpers. Browser and Node.
// Values: null, boolean, number (int as Number, or BigInt above 2^53), string, Uint8Array (data),
// Date, Array, Map-like plain object (dict), {UID: n}.

export class PlistError extends Error {}

export function parseBplist(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (b.length < 40 || String.fromCharCode(...b.subarray(0, 6)) !== 'bplist') throw new PlistError('not a binary plist');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const t = b.length - 32;
  const offSize = b[t + 6], refSize = b[t + 7];
  const num = Number(dv.getBigUint64(t + 8)), top = Number(dv.getBigUint64(t + 16)), table = Number(dv.getBigUint64(t + 24));
  if (!(offSize >= 1 && offSize <= 8 && refSize >= 1 && refSize <= 8) || table + num * offSize > t || top >= num)
    throw new PlistError('bad plist trailer');
  const uint = (p, n) => { let v = 0; for (let i = 0; i < n; i++) v = v * 256 + b[p + i]; return v; };
  const offsets = new Array(num);
  for (let i = 0; i < num; i++) offsets[i] = uint(table + i * offSize, offSize);
  const cache = new Array(num);
  const busy = new Uint8Array(num);
  const utf8 = new TextDecoder('utf-8'), utf16 = new TextDecoder('utf-16be');

  function len(p, low) {
    if (low !== 15) return [low, p + 1];
    const m = b[p + 1];
    if ((m >> 4) !== 1) throw new PlistError('bad length');
    const n = 1 << (m & 15);
    return [uint(p + 2, n), p + 2 + n];
  }
  function obj(i) {
    if (i >= num) throw new PlistError('bad object ref');
    if (cache[i] !== undefined) return cache[i];
    if (busy[i]) throw new PlistError('cyclic plist');
    busy[i] = 1;
    const p = offsets[i];
    if (p >= t) throw new PlistError('bad offset');
    const m = b[p], hi = m >> 4, low = m & 15;
    let v;
    switch (hi) {
      case 0: v = low === 8 ? false : low === 9 ? true : null; break;
      case 1: {
        const n = 1 << low;
        if (n === 8) { v = dv.getBigInt64(p + 1); v = (v >= -(2n ** 53n) && v <= 2n ** 53n) ? Number(v) : v; }
        else if (n === 16) v = Number(dv.getBigInt64(p + 9));
        else v = uint(p + 1, n);
        break;
      }
      case 2: v = low === 2 ? dv.getFloat32(p + 1) : dv.getFloat64(p + 1); break;
      case 3: v = new Date((dv.getFloat64(p + 1) + 978307200) * 1000); break;
      case 4: { const [n, s] = len(p, low); if (s + n > t) throw new PlistError('data out of range'); v = b.subarray(s, s + n); break; }
      case 5: { const [n, s] = len(p, low); v = utf8.decode(b.subarray(s, s + n)); break; }
      case 6: { const [n, s] = len(p, low); v = utf16.decode(b.subarray(s, s + 2 * n)); break; }
      case 7: { const [n, s] = len(p, low); v = utf8.decode(b.subarray(s, s + n)); break; }
      case 8: v = { UID: uint(p + 1, low + 1) }; break;
      case 10: case 12: {
        const [n, s] = len(p, low);
        v = []; cache[i] = v;
        for (let k = 0; k < n; k++) v.push(obj(uint(s + k * refSize, refSize)));
        break;
      }
      case 13: {
        const [n, s] = len(p, low);
        v = {}; cache[i] = v;
        for (let k = 0; k < n; k++) {
          const key = obj(uint(s + k * refSize, refSize));
          v[String(key)] = obj(uint(s + (n + k) * refSize, refSize));
        }
        break;
      }
      default: throw new PlistError('unknown plist type ' + hi);
    }
    busy[i] = 0;
    cache[i] = v;
    return v;
  }
  return obj(top);
}

const isUID = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array) && 'UID' in v && Object.keys(v).length === 1;

/** NSKeyedArchiver view: archive.root, archive.get(obj, key) follows UIDs; arrays from NS.objects. */
export class KeyedArchive {
  constructor(plist) {
    if (!plist || !Array.isArray(plist.$objects) || !plist.$top) throw new PlistError('not an NSKeyedArchiver archive');
    this.objects = plist.$objects;
    this.root = this.deref(plist.$top.root);
  }
  deref(v) {
    for (let guard = 0; isUID(v) && guard < 8; guard++) {
      if (v.UID >= this.objects.length) throw new PlistError('bad UID');
      v = this.objects[v.UID];
    }
    return v === '$null' ? null : v;
  }
  get(obj, key) { return obj ? this.deref(obj[key]) : undefined; }
  className(obj) { const c = this.get(obj, '$class'); return c ? c.$classname : undefined; }
  string(obj, key) {
    const v = this.get(obj, key);
    if (v == null) return null;
    if (typeof v === 'string') return v;
    if (typeof v === 'object' && 'NS.string' in v) return String(this.deref(v['NS.string']));
    if (typeof v === 'object' && 'NS.bytes' in v) return new TextDecoder().decode(this.deref(v['NS.bytes']));
    return String(v);
  }
  array(obj, key) {
    const v = this.get(obj, key);
    if (v == null) return [];
    const list = Array.isArray(v) ? v : this.deref(v['NS.objects']) || [];
    return list.map((x) => this.deref(x));
  }
}
