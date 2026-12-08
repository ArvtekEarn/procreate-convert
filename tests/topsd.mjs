// node tests/topsd.mjs in.procreate out.psd
import { openAsBlob, writeFileSync } from 'node:fs';
import { openProcreate } from '../lib/procreate.js';
import { toPsd } from '../lib/convert.js';
const t0 = Date.now();
const doc = await openProcreate(await openAsBlob(process.argv[2]));
const psd = await toPsd(doc);
writeFileSync(process.argv[3], Buffer.from(await psd.arrayBuffer()));
console.log(process.argv[2].split('/').pop(), `${doc.width}x${doc.height}`, doc.layerCount, 'layers', (psd.size / 1e6).toFixed(1) + ' MB', Date.now() - t0, 'ms');
