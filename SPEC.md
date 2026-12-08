# procreate-convert (Lab #41, small bet; his GO 7 Dec 2026 19:34)

## What
Static page: .procreate → layered PSD, PNG, JPG, ORA (Krita/GIMP), every layer as PNG (ZIP). In the browser, nothing
uploaded, full size, free. Pages EN, FR, DE, IT, NL (the languages toPSD lacks).

## Why (evidence, 7 Dec 2026, ideas.md)
- Google autocomplete: "procreate file to psd/photoshop/png/krita/pc", "open procreate file on windows", DE "procreate
  datei öffnen", FR "ouvrir fichier procreate".
- toPSD (topsd.app, Oct 2026): TrustMRR $58.49 last 30 d; charges $3.90/file or $24.90 lifetime for full-size PSD;
  EN/ES/PT-BR/JA/ZH only.
- Silicate (MIT) has a free web viewer, but it needs WebGPU, is English-only and is a viewer, not a converter page.
  Our edge: free full-size layered PSD + ORA, plain JS (any browser), 5 languages as separate SEO pages.

## v1 (done 7 Dec)
- `lib/bplist.js` binary plist + NSKeyedArchiver; `lib/decompress.js` LZO1X (.chunk) + Apple bv41 LZ4 (.lz4), bounds-checked;
  `lib/procreate.js` document, tiles, flips, rotation (checked against QuickLook thumbnails: mean diff 0.0), unpremultiply;
  `lib/psd.js` PSD writer (RLE, groups via lsct, luni names, blend keys, clipping, alpha lock, user masks, ICC 1039, dpi 1005);
  `lib/convert.js` PSD/ORA/layers; `lib/zip.js` from fcm-convert.
- Tests: 5 unit (PackBits round trip, LZ4 incl. cross-block match, 300 corruptions → DecompressError only, bplist,
  truncated files → ProcreateError); all 5 public Silicate samples (LZO and LZ4, 1–55 layers, 26 blend modes, groups,
  clipping, mask) → PSD read by psd-tools; merged image = page PNG (≤1 level); Chromium e2e on the FR page (PSD, PNG,
  JPG, ORA, ZIP, bad file, 5 languages). `CORPUS=/tmp/pc-corpus sh tests/run_all.sh` after `sh tests/fetch_corpus.sh`.
- Speed (node): 2118×1836, 55 layers → 5.3 MB PSD in 2.7 s.

## Not checked / out
- Not opened in real Photoshop, Krita or GIMP (none here): psd-tools reads every PSD; ORA follows the spec but zip entries
  carry a timestamp extra field. Ask a user or him to open one file once.
- No sample from Procreate 5.2+ with text layers, Reference layers, or a 16k canvas: memory for huge canvases untested.
- Out: Procreate Dreams, brush (.brushset) and swatch files, writing .procreate.

## Money
Free page, €0 expected at first; the test is traffic. Later, if visits come: a coffee link, or ads-free paid batch. Kill if
< 300 visits in 8 weeks after indexing.

## Going live (needs his yes)
Public repo ArvtekEarn/procreate-convert + gh-pages branch → https://arvtekearn.github.io/procreate-convert/ (no Netlify
credits). Add the sitemap to the org root robots.txt; he submits it in Search Console (1 min, his account).
