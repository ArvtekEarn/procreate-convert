#!/bin/sh
# Full check: unit tests, every fixture (and CORPUS dir if set: sh tests/fetch_corpus.sh) to PSD checked by psd-tools,
# then the browser test. Needs node 20, python3 with psd-tools, pillow, numpy, playwright.
set -e
cd "$(dirname "$0")/.."
node --test tests/ >/dev/null && echo "unit ok"
out=$(mktemp -d)
for f in tests/fixtures/*.procreate ${CORPUS:+$CORPUS/*.procreate}; do b=$(basename "$f" .procreate); node tests/topsd.mjs "$f" "$out/$b.psd"; done
python3 tests/check_psd.py "$out"/*.psd 2>&1 | grep -v -i warn
python3 build.py >/dev/null
python3 tests/seo_check.py
python3 tests/e2e.py 2>&1 | grep -v '"GET '
