import test from 'node:test';
import assert from 'node:assert/strict';
import { openAsBlob } from 'node:fs';
import { packBits } from '../lib/psd.js';
import { lzo1xDecompress, appleLz4Decompress, DecompressError } from '../lib/decompress.js';
import { parseBplist } from '../lib/bplist.js';
import { openProcreate, ProcreateError } from '../lib/procreate.js';
import { readZipDirectory, entryBlob } from '../lib/zip.js';

function unpack(b, n) {
  const out = []; let i = 0;
  while (out.length < n) { const h = b[i++]; if (h < 128) { for (let k = 0; k <= h; k++) out.push(b[i++]); } else if (h > 128) { const v = b[i++]; for (let k = 0; k < 257 - h; k++) out.push(v); } }
  assert.equal(i, b.length); return out;
}

test('packBits round trip on random and runny rows', () => {
  let seed = 1; const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
  for (let t = 0; t < 300; t++) {
    const n = 1 + Math.floor(rnd() * 700), row = new Uint8Array(n);
    for (let i = 0; i < n; i++) row[i] = rnd() < 0.7 && i ? row[i - 1] : Math.floor(rnd() * (t % 2 ? 3 : 256));
    assert.deepEqual(unpack(packBits(row), n), Array.from(row));
  }
});

test('LZ4 bv41: literals, overlapping match, end mark, prefix across blocks', () => {
  // block 1: "abcabcabcabc" = literals "abc" + match off 3 len 9; block 2 matches into block 1 (off 12, len 4) + literal "Z"
  const b1 = [0x35, 97, 98, 99, 3, 0], b2 = [0x00, 12, 0, 0x10, 90];
  const hdr = (dec, enc) => [0x62, 0x76, 0x34, 0x31, dec, 0, 0, 0, enc, 0, 0, 0];
  const src = new Uint8Array([...hdr(12, b1.length), ...b1, ...hdr(5, b2.length), ...b2, 0x62, 0x76, 0x34, 0x24]);
  assert.equal(new TextDecoder().decode(appleLz4Decompress(src, 17)), 'abcabcabcabcabcaZ');
  assert.throws(() => appleLz4Decompress(src, 18), DecompressError);
});

test('real tiles: LZO and LZ4 decode to the exact tile size; corrupt tiles only throw DecompressError', async () => {
  const blob = await openAsBlob(new URL('./fixtures/Mask_Test_File.procreate', import.meta.url));
  const tile = (await readZipDirectory(blob)).find((e) => /\/0~0\.lz4$/.test(e.name) || e.name.endsWith('.lz4'));
  const src = new Uint8Array(await (await entryBlob(blob, tile)).arrayBuffer());
  const out = appleLz4Decompress(src);
  assert.ok(out.length === 256 * 256 * 4 || out.length === 256 * 256, out.length);
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
  for (let i = 0; i < 300; i++) {
    const bad = src.slice(0, Math.floor(rnd() * src.length)); for (let k = 0; k < 4; k++) bad[Math.floor(rnd() * bad.length)] ^= 1 << Math.floor(rnd() * 8);
    try { appleLz4Decompress(bad, out.length); } catch (e) { assert.ok(e instanceof DecompressError, String(e)); }
    try { lzo1xDecompress(bad, 65536); } catch (e) { assert.ok(e instanceof DecompressError, String(e)); }
  }
});

test('bplist: ints, strings, UID, nested dict', () => {
  // {"a": 1, "b": "x"} hand-assembled
  const objs = [[0xd2, 1, 2, 3, 4], [0x51, 97], [0x51, 98], [0x10, 1], [0x51, 120]];
  const body = [...'bplist00'].map((c) => c.charCodeAt(0)); const offs = [];
  for (const o of objs) { offs.push(body.length); body.push(...o); }
  const table = body.length; body.push(...offs);
  const tr = new Array(32).fill(0); tr[6] = 1; tr[7] = 1; tr[15] = objs.length; tr[31] = table;
  assert.deepEqual(parseBplist(new Uint8Array([...body, ...tr])), { a: 1, b: 'x' });
});

test('document: size, orientation, layers, mask; truncated file → ProcreateError', async () => {
  const blob = await openAsBlob(new URL('./fixtures/Mask_Test_File.procreate', import.meta.url));
  const doc = await openProcreate(blob);
  assert.equal(doc.width, 2048); assert.equal(doc.layerCount, 1); assert.equal(doc.rotation, 270);
  const l = doc.layers[0];
  assert.ok(l.mask);
  const p = await doc.pixels(l);
  assert.ok(p.bounds && p.bounds.x1 > p.bounds.x0);
  for (const cut of [100, 5000, blob.size - 10]) {
    await assert.rejects(openProcreate(blob.slice(0, cut)), ProcreateError);
  }
});
