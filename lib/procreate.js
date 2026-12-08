// .procreate reader: a zip with Document.archive (NSKeyedArchiver plist) and per-layer tiles
// "<layer UUID>/<col>~<row>.chunk" (LZO1X) or ".lz4" (Apple bv41). Tiles are tileSize² RGBA premultiplied,
// edge tiles cropped; tile rows (and pixel rows) count from the bottom of the canvas.
// Format reference: Silicate (github.com/Axaril/silicate, MIT).

import { readZipDirectory, entryBlob } from './zip.js';
import { parseBplist, KeyedArchive } from './bplist.js';
import { lzo1xDecompress, appleLz4Decompress } from './decompress.js';

export class ProcreateError extends Error {}

// Procreate blend id → [PSD key, name]
export const BLEND = {
  0: ['norm', 'Normal'], 1: ['mul ', 'Multiply'], 2: ['scrn', 'Screen'], 3: ['lddg', 'Add'], 4: ['lite', 'Lighten'],
  5: ['smud', 'Exclusion'], 6: ['diff', 'Difference'], 7: ['fsub', 'Subtract'], 8: ['lbrn', 'Linear Burn'],
  9: ['div ', 'Color Dodge'], 10: ['idiv', 'Color Burn'], 11: ['over', 'Overlay'], 12: ['hLit', 'Hard Light'],
  13: ['colr', 'Color'], 14: ['lum ', 'Luminosity'], 15: ['hue ', 'Hue'], 16: ['sat ', 'Saturation'],
  17: ['sLit', 'Soft Light'], 19: ['dark', 'Darken'], 20: ['hMix', 'Hard Mix'], 21: ['vLit', 'Vivid Light'],
  22: ['lLit', 'Linear Light'], 23: ['pLit', 'Pin Light'], 24: ['lgCl', 'Lighter Color'], 25: ['dkCl', 'Darker Color'],
  26: ['fdiv', 'Divide'],
};

const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'bigint' ? Number(v) : d);

function parseSize(s) {
  const m = /^\{\s*(\d+)\s*,\s*(\d+)\s*\}$/.exec(String(s || ''));
  if (!m) throw new ProcreateError('bad canvas size');
  return [Number(m[1]), Number(m[2])];
}

function layerInfo(ka, o) {
  if (!o) return null;
  let blend = 0;
  for (const k of ['extendedBlend2', 'extendedBlend', 'blend']) {
    const v = ka.get(o, k);
    if (typeof v === 'number' && BLEND[v]) { blend = v; break; }
  }
  return {
    kind: 'layer',
    uuid: ka.string(o, 'UUID'),
    name: ka.string(o, 'name') || 'Layer',
    opacity: Math.min(1, Math.max(0, num(ka.get(o, 'opacity'), 1))),
    hidden: !!ka.get(o, 'hidden'),
    clipped: !!ka.get(o, 'clipped'),
    alphaLocked: !!ka.get(o, 'preserve'),
    blend,
    mask: layerInfo(ka, ka.get(o, 'mask')),
  };
}

function hierarchy(ka, o) {
  if (ka.className(o) === 'SilicaGroup') {
    return {
      kind: 'group',
      name: ka.string(o, 'name') || 'Group',
      opacity: Math.min(1, Math.max(0, num(ka.get(o, 'opacity'), 1))),
      hidden: !!ka.get(o, 'isHidden'),
      collapsed: !!ka.get(o, 'isCollapsed'),
      children: ka.array(o, 'children').map((c) => hierarchy(ka, c)),
    };
  }
  return layerInfo(ka, o);
}

/** Open a .procreate Blob/File. Returns a document with metadata and a pixels(layer) loader. */
export async function openProcreate(blob) {
  let entries;
  try { entries = await readZipDirectory(blob); } catch (e) { throw new ProcreateError('not a .procreate file (not a zip)'); }
  const byName = new Map(entries.map((e) => [e.name, e]));
  const docEntry = byName.get('Document.archive');
  if (!docEntry) throw new ProcreateError('not a .procreate file (no Document.archive)');
  let ka;
  try {
    ka = new KeyedArchive(parseBplist(new Uint8Array(await (await entryBlob(blob, docEntry)).arrayBuffer())));
  } catch (e) { throw new ProcreateError('damaged Document.archive: ' + e.message); }
  const root = ka.root;
  const [width, height] = parseSize(ka.get(root, 'size'));
  const tileSize = num(ka.get(root, 'tileSize'), 256);
  if (!(width > 0 && height > 0 && width <= 32768 && height <= 32768 && tileSize >= 16 && tileSize <= 4096))
    throw new ProcreateError('unsupported canvas size');
  const bgData = ka.get(root, 'backgroundColor');
  let background = [1, 1, 1, 1];
  if (bgData instanceof Uint8Array && bgData.length === 16) {
    const dv = new DataView(bgData.buffer, bgData.byteOffset, 16);
    background = [0, 1, 2, 3].map((i) => Math.min(1, Math.max(0, dv.getFloat32(i * 4, true))));
  }
  const cp = ka.get(root, 'colorProfile');
  const iccData = cp ? ka.get(cp, 'SiColorProfileArchiveICCDataKey') : null;
  const icc = iccData instanceof Uint8Array ? iccData : null;
  const iccName = cp ? ka.string(cp, 'SiColorProfileArchiveICCNameKey') : null;
  const layers = ka.array(root, 'unwrappedLayers').map((o) => hierarchy(ka, o)).filter(Boolean);
  const composite = layerInfo(ka, ka.get(root, 'composite'));

  // tiles per uuid
  const tiles = new Map();
  for (const e of entries) {
    const m = /^([^/]+)\/(\d+)~(\d+)\.(chunk|lz4)$/.exec(e.name);
    if (!m) continue;
    if (!tiles.has(m[1])) tiles.set(m[1], []);
    tiles.get(m[1]).push({ col: +m[2], row: +m[3], lz4: m[4] === 'lz4', entry: e });
  }
  const cols = Math.ceil(width / tileSize), rows = Math.ceil(height / tileSize);
  const flipH = !!ka.get(root, 'flippedHorizontally'), flipV = !!ka.get(root, 'flippedVertically');
  // orientation: 1 none, 2 180°, 3 270° clockwise, 4 90° clockwise (checked against QuickLook thumbnails)
  const orientation = num(ka.get(root, 'orientation'), 1);
  const rot = { 2: 180, 3: 270, 4: 90 }[orientation] || 0;
  const outW = rot % 180 ? height : width, outH = rot % 180 ? width : height;
  // canvas pixel (x, y), top-down after flips → output index
  const place = rot === 0 ? (x, y) => y * outW + x
    : rot === 90 ? (x, y) => x * outW + (height - 1 - y)
    : rot === 180 ? (x, y) => (height - 1 - y) * outW + (width - 1 - x)
    : (x, y) => (width - 1 - x) * outW + y;
  const placeRect = (x0, y0, x1, y1) => rot === 0 ? [x0, y0, x1, y1]
    : rot === 90 ? [height - y1, x0, height - y0, x1]
    : rot === 180 ? [width - x1, height - y1, width - x0, height - y0]
    : [y0, width - x1, y1, width - x0];

  /** Pixels of a layer in display orientation. gray=true for masks (1 byte/px). RGBA is straight (not premultiplied).
   *  Returns {data, bounds:{x0,y0,x1,y1}|null} (bounds = rect with any tile, for PSD layer extents). */
  async function pixels(layer, gray = false) {
    const ch = gray ? 1 : 4;
    const data = new Uint8ClampedArray(outW * outH * ch);
    if (gray) data.fill(255); // a mask is white (visible) where it has no tile
    const list = tiles.get(layer.uuid) || [];
    let bx0 = outW, by0 = outH, bx1 = 0, by1 = 0;
    for (const t of list) {
      if (t.col >= cols || t.row >= rows) continue;
      const tw = t.col === cols - 1 ? width - t.col * tileSize : tileSize;
      const th = t.row === rows - 1 ? height - t.row * tileSize : tileSize;
      const src = new Uint8Array(await (await entryBlob(blob, t.entry)).arrayBuffer());
      const len = tw * th * ch;
      let px;
      try { px = t.lz4 ? appleLz4Decompress(src, len) : lzo1xDecompress(src, len); }
      catch (e) { throw new ProcreateError(`damaged tile ${t.entry.name}: ${e.message}`); }
      // stored y counts from the bottom unless flippedVertically; x mirrored if flippedHorizontally
      for (let y = 0; y < th; y++) {
        const sy = t.row * tileSize + y;
        const dy = flipV ? sy : height - 1 - sy;
        const rowSrc = y * tw * ch;
        for (let x = 0; x < tw; x++) {
          const sx = t.col * tileSize + x;
          const dx = flipH ? width - 1 - sx : sx;
          const s = rowSrc + x * ch, d = place(dx, dy) * ch;
          if (gray) { data[d] = px[s]; continue; }
          const a = px[s + 3];
          if (a === 0) continue;
          if (a === 255) { data[d] = px[s]; data[d + 1] = px[s + 1]; data[d + 2] = px[s + 2]; data[d + 3] = 255; continue; }
          const k = 255 / a;
          data[d] = px[s] * k + 0.5; data[d + 1] = px[s + 1] * k + 0.5; data[d + 2] = px[s + 2] * k + 0.5; data[d + 3] = a;
        }
      }
      const x0 = t.col * tileSize, x1 = x0 + tw, y0 = t.row * tileSize, y1 = y0 + th;
      const [dx0, dx1] = flipH ? [width - x1, width - x0] : [x0, x1];
      const [dy0, dy1] = flipV ? [y0, y1] : [height - y1, height - y0];
      const [rx0, ry0, rx1, ry1] = placeRect(dx0, dy0, dx1, dy1);
      bx0 = Math.min(bx0, rx0); bx1 = Math.max(bx1, rx1); by0 = Math.min(by0, ry0); by1 = Math.max(by1, ry1);
    }
    return { data, bounds: bx1 > bx0 ? { x0: bx0, y0: by0, x1: bx1, y1: by1 } : null };
  }

  const thumbEntry = byName.get('QuickLook/Thumbnail.png');
  const count = (list) => list.reduce((n, l) => n + (l.kind === 'group' ? count(l.children) : 1), 0);
  return {
    name: ka.string(root, 'name'), width: outW, height: outH, canvasWidth: width, canvasHeight: height, tileSize, background,
    backgroundHidden: !!ka.get(root, 'backgroundHidden'),
    dpi: num(ka.get(root, 'SilicaDocumentArchiveDPIKey'), 0) || null,
    orientation, rotation: rot, flipH, flipV,
    icc, iccName, layers, composite, layerCount: count(layers),
    hasTiles: (l) => (tiles.get(l.uuid) || []).length > 0,
    pixels,
    thumbnail: thumbEntry ? () => entryBlob(blob, thumbEntry).then((b) => new Blob([b], { type: 'image/png' })) : null,
  };
}
