import { openProcreate, ProcreateError } from './lib/procreate.js';
import { toPsd, compositeImage, layerImages } from './lib/convert.js';
import { writeZip } from './lib/zip.js';

const T = window.T;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
let busy = Promise.resolve(); // one heavy job at a time (memory)

const p3 = (doc) => /p3/i.test(doc.iccName || '');
function canvasFor(doc, rgba, w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const opts = p3(doc) ? { colorSpace: 'display-p3' } : {};
  const ctx = c.getContext('2d', opts);
  let img;
  try { img = new ImageData(rgba, w, h, opts); } catch { img = new ImageData(rgba, w, h); }
  ctx.putImageData(img, 0, 0);
  return c;
}
const toBlob = (c, type, q) => new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error(T.err_mem))), type, q));
function save(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function job(div, fn) {
  const run = async () => {
    const bar = div.querySelector('progress'), msg = div.querySelector('.msg');
    div.querySelectorAll('button').forEach((b) => (b.disabled = true));
    bar.hidden = false; bar.removeAttribute('value'); msg.textContent = T.working;
    try { await fn((d, t) => { bar.max = t; bar.value = d; }); msg.textContent = ''; }
    catch (e) { console.error(e); msg.textContent = (e instanceof RangeError ? T.err_mem : T.err_bad) + ' (' + e.message + ')'; }
    bar.hidden = true;
    div.querySelectorAll('button').forEach((b) => (b.disabled = false));
  };
  busy = busy.then(run, run);
}

async function add(file) {
  const div = document.createElement('div');
  div.className = 'file';
  div.innerHTML = `<h3>${esc(file.name)}</h3><p class="small msg">${esc(T.working)}</p>`;
  $('files').appendChild(div);
  let doc;
  try { doc = await openProcreate(file); }
  catch (e) {
    div.querySelector('.msg').outerHTML = `<p class="err">${esc(T.err_bad)}</p><p class="small">${esc(e instanceof ProcreateError ? e.message : String(e))}</p>`;
    return;
  }
  const base = file.name.replace(/\.procreate$/i, '') || 'artwork';
  const list = [];
  const walk = (ls, d) => ls.forEach((l) => { list.push('&nbsp;'.repeat(d * 3) + (l.kind === 'group' ? '▾ ' : '') + esc(l.name) + (l.hidden ? ' <i>(' + esc(T.hidden) + ')</i>' : '')); if (l.kind === 'group') walk(l.children, d + 1); });
  walk(doc.layers, 0);
  div.innerHTML = `<h3>${esc(file.name)}</h3>
    <p class="small">${doc.width} × ${doc.height} px · ${doc.layerCount} ${esc(T.layers_n)}${doc.dpi ? ` · ${Math.round(doc.dpi)} dpi` : ''}${doc.iccName ? ` · ${esc(doc.iccName)}` : ''}</p>
    <div class="pv"><figure><img alt=""><figcaption>${esc(T.preview)}</figcaption></figure></div>
    <details class="layers"><summary>${esc(T.layer_list)}</summary>${list.join('<br>')}</details>
    <button class="btn" data-k="psd">PSD ${esc(T.layered)}</button>
    <button class="btn alt" data-k="png">PNG</button>
    <button class="btn alt" data-k="jpg">JPG</button>
    <button class="btn alt" data-k="ora">ORA (Krita, GIMP)</button>
    <button class="btn alt" data-k="zip">${esc(T.layers_zip)}</button>
    <progress hidden></progress><p class="small msg"></p>`;
  if (doc.thumbnail) doc.thumbnail().then((b) => { div.querySelector('img').src = URL.createObjectURL(b); }).catch(() => {});
  const enc = (rgba, w, h) => toBlob(canvasFor(doc, rgba, w, h), 'image/png');
  const actions = {
    psd: (prog) => toPsd(doc, prog).then((b) => save(b, base + '.psd')),
    png: async () => save(await toBlob(canvasFor(doc, await compositeImage(doc, !doc.backgroundHidden), doc.width, doc.height), 'image/png'), base + '.png'),
    jpg: async () => save(await toBlob(canvasFor(doc, await compositeImage(doc, true), doc.width, doc.height), 'image/jpeg', 0.92), base + '.jpg'),
    zip: async (prog) => {
      const { files } = await layerImages(doc, enc, prog);
      save(await writeZip(files), base + ' layers.zip');
    },
    ora: async (prog) => {
      const { files, stackXml } = await layerImages(doc, enc, prog);
      const merged = await enc(await compositeImage(doc, !doc.backgroundHidden), doc.width, doc.height);
      const tc = canvasFor(doc, await compositeImage(doc, !doc.backgroundHidden), doc.width, doc.height);
      const s = Math.min(1, 256 / Math.max(doc.width, doc.height));
      const th = document.createElement('canvas'); th.width = Math.max(1, Math.round(doc.width * s)); th.height = Math.max(1, Math.round(doc.height * s));
      th.getContext('2d').drawImage(tc, 0, 0, th.width, th.height);
      save(new Blob([await writeZip([
        { name: 'mimetype', blob: new Blob(['image/openraster']) },
        { name: 'stack.xml', blob: new Blob([stackXml]) },
        ...files.map((f) => ({ name: 'data/' + f.name, blob: f.blob })),
        { name: 'mergedimage.png', blob: merged },
        { name: 'Thumbnails/thumbnail.png', blob: await toBlob(th, 'image/png') },
      ])], { type: 'image/openraster' }), base + '.ora');
    },
  };
  div.querySelectorAll('button[data-k]').forEach((b) => b.addEventListener('click', () => job(div, actions[b.dataset.k])));
}

const addAll = (fl) => { for (const f of fl) add(f); };
$('pick').addEventListener('change', (e) => addAll(e.target.files));
const drop = $('drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); addAll(e.dataTransfer.files); });
