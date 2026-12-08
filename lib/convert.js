// .procreate document → layered PSD / flat image. Shared by the page and the tests.
import { BLEND } from './procreate.js';
import { PsdWriter } from './psd.js';

/** Flatten RGBA (straight) over an opaque colour [r,g,b] 0-255, in place. */
export function flatten(rgba, rgb) {
  for (let p = 0; p < rgba.length; p += 4) {
    const a = rgba[p + 3] / 255, k = 1 - a;
    rgba[p] = rgba[p] * a + rgb[0] * k + 0.5;
    rgba[p + 1] = rgba[p + 1] * a + rgb[1] * k + 0.5;
    rgba[p + 2] = rgba[p + 2] * a + rgb[2] * k + 0.5;
    rgba[p + 3] = 255;
  }
  return rgba;
}

export const bgRGB = (doc) => doc.background.slice(0, 3).map((v) => Math.round(v * 255));

/** Composite as RGBA (straight). withBackground: flatten over the canvas colour (white if hidden). */
export async function compositeImage(doc, withBackground = true) {
  const { data } = await doc.pixels(doc.composite);
  if (withBackground) flatten(data, doc.backgroundHidden ? [255, 255, 255] : bgRGB(doc));
  return data;
}

/** Top-to-bottom items with Procreate's clipping rule (clips only onto a layer below in the same group). */
function items(list, out = []) {
  const clipped = new Array(list.length).fill(false);
  let base = false;
  for (let i = list.length - 1; i >= 0; i--) {
    const l = list[i];
    if (l.kind === 'group') base = false;
    else { clipped[i] = l.clipped && base; if (!l.clipped) base = true; }
  }
  list.forEach((l, i) => {
    if (l.kind === 'group') { out.push({ t: 'start', l }); items(l.children, out); out.push({ t: 'end', l }); }
    else out.push({ t: 'layer', l, clipped: clipped[i] });
  });
  return out;
}

/** Build the PSD. onProgress(done, total). Returns a Blob. */
export async function toPsd(doc, onProgress = () => {}) {
  const w = new PsdWriter(doc.width, doc.height);
  const list = items(doc.layers).reverse(); // PSD records go bottom to top
  const total = list.length + 2;
  let done = 0;
  // background colour layer at the bottom
  const bg = new Uint8ClampedArray(doc.width * doc.height * 4);
  flatten(bg, bgRGB(doc));
  w.add({ type: 'layer', name: 'Background color', opacity: 1, hidden: doc.backgroundHidden, blend: 'norm', rgba: bg,
    bounds: { x0: 0, y0: 0, x1: doc.width, y1: doc.height } });
  onProgress(++done, total);
  for (const it of list) {
    // reversed: an 'end' item now comes first (bottom), then children, then 'start' = the folder record
    if (it.t === 'end') w.add({ type: 'groupEnd' });
    else if (it.t === 'start') w.add({ type: 'group', name: it.l.name, opacity: it.l.opacity, hidden: it.l.hidden, collapsed: it.l.collapsed });
    else {
      const l = it.l;
      const { data, bounds } = await doc.pixels(l);
      let mask = null;
      if (l.mask) {
        const m = await doc.pixels(l.mask, true);
        mask = { gray: m.data, bounds: m.bounds, disabled: l.mask.hidden, defaultColor: 255 };
      }
      w.add({ type: 'layer', name: l.name, opacity: l.opacity, hidden: l.hidden, blend: (BLEND[l.blend] || BLEND[0])[0],
        clipped: it.clipped, alphaLocked: l.alphaLocked, rgba: data, bounds, mask });
    }
    onProgress(++done, total);
    await new Promise((r) => setTimeout(r, 0));
  }
  const merged = await compositeImage(doc, true);
  const blob = w.finish(merged, { icc: doc.icc, dpi: doc.dpi });
  onProgress(total, total);
  return blob;
}

const ORA_BLEND = {
  0: 'svg:src-over', 1: 'svg:multiply', 2: 'svg:screen', 3: 'svg:plus', 4: 'svg:lighten', 5: 'svg:exclusion',
  6: 'svg:difference', 9: 'svg:color-dodge', 10: 'svg:color-burn', 11: 'svg:overlay', 12: 'svg:hard-light',
  13: 'svg:color', 14: 'svg:luminosity', 15: 'svg:hue', 16: 'svg:saturation', 17: 'svg:soft-light', 19: 'svg:darken',
};
const xml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/**
 * Every layer as its own full-canvas image, plus OpenRaster (Krita, GIMP, MyPaint) stack.
 * encodePng(rgba, w, h) → Promise<Blob>. Returns {files: [{name, blob}], stackXml}.
 * Masks are applied to the pixels (ORA has no masks).
 */
export async function layerImages(doc, encodePng, onProgress = () => {}) {
  const files = [];
  const used = new Set();
  let n = 0, done = 0;
  const total = doc.layerCount;
  const fileName = (name) => {
    let b = String(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'Layer', i = 2, s = b;
    while (used.has(s.toLowerCase())) s = `${b} (${i++})`;
    used.add(s.toLowerCase());
    return s;
  };
  async function stack(list, depth) {
    let out = '';
    for (const l of list) {
      const pad = '  '.repeat(depth);
      const vis = l.hidden ? 'hidden' : 'visible';
      if (l.kind === 'group') {
        out += `${pad}<stack name="${xml(l.name)}" opacity="${l.opacity.toFixed(3)}" visibility="${vis}" isolation="auto">\n`;
        out += await stack(l.children, depth + 1);
        out += `${pad}</stack>\n`;
        continue;
      }
      const { data } = await doc.pixels(l);
      if (l.mask && !l.mask.hidden) {
        const m = (await doc.pixels(l.mask, true)).data;
        for (let i = 0; i < m.length; i++) if (m[i] !== 255) data[i * 4 + 3] = (data[i * 4 + 3] * m[i] + 127) / 255;
      }
      const name = `${String(++n).padStart(3, '0')} ${fileName(l.name)}.png`;
      files.push({ name, blob: await encodePng(data, doc.width, doc.height) });
      out += `${pad}<layer name="${xml(l.name)}" src="data/${xml(name)}" x="0" y="0" opacity="${l.opacity.toFixed(3)}" visibility="${vis}" composite-op="${ORA_BLEND[l.blend] || 'svg:src-over'}"/>\n`;
      onProgress(++done, total);
      await new Promise((r) => setTimeout(r, 0));
    }
    return out;
  }
  let body = await stack(doc.layers, 2);
  const bg = new Uint8ClampedArray(doc.width * doc.height * 4);
  flatten(bg, bgRGB(doc));
  files.push({ name: `${String(++n).padStart(3, '0')} Background color.png`, blob: await encodePng(bg, doc.width, doc.height) });
  body += `    <layer name="Background color" src="data/${xml(files[files.length - 1].name)}" x="0" y="0" opacity="1.000" visibility="${doc.backgroundHidden ? 'hidden' : 'visible'}" composite-op="svg:src-over"/>\n`;
  const stackXml = `<?xml version="1.0" encoding="UTF-8"?>\n<image version="0.0.3" w="${doc.width}" h="${doc.height}"${doc.dpi ? ` xres="${Math.round(doc.dpi)}" yres="${Math.round(doc.dpi)}"` : ''}>\n  <stack>\n${body}  </stack>\n</image>\n`;
  return { files, stackXml };
}
