# Procreate → PSD, PNG, ORA

Free in-browser converter for `.procreate` files: layered PSD (names, groups, opacity, blend modes, clipping, masks,
colour profile), flat PNG/JPG, OpenRaster for Krita and GIMP, or every layer as PNG. Nothing is uploaded.
Pages in EN, FR, DE, IT, NL.

- `python3 build.py` → `dist/`. Tests: `sh tests/fetch_corpus.sh && CORPUS=/tmp/pc-corpus sh tests/run_all.sh`
  (node 20, python3 with psd-tools, pillow, numpy, playwright).
- Format knowledge from [Silicate](https://github.com/Axaril/silicate) (MIT), see NOTICE-silicate.txt.

Not affiliated with Savage Interactive. Procreate is their trademark. MIT licence.
