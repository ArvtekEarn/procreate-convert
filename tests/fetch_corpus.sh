#!/bin/sh
# Download the public MIT sample files of Silicate (github.com/Axaril/silicate, Git LFS) into $1 (default /tmp/pc-corpus).
set -e
out=${1:-/tmp/pc-corpus}; mkdir -p "$out"
tmp=$(mktemp -d); git clone -q --depth 1 https://github.com/Axaril/silicate "$tmp/s" 2>/dev/null || GIT_LFS_SKIP_SMUDGE=1 git clone -q --depth 1 https://github.com/Axaril/silicate "$tmp/s"
for f in "$tmp"/s/demo_files/*.procreate; do
  oid=$(sed -n 's/^oid sha256://p' "$f"); size=$(sed -n 's/^size //p' "$f")
  [ -n "$oid" ] || { cp "$f" "$out/"; continue; }
  url=$(curl -s -X POST -H "Accept: application/vnd.git-lfs+json" -H "Content-Type: application/vnd.git-lfs+json" \
    https://github.com/Axaril/silicate.git/info/lfs/objects/batch \
    -d "{\"operation\":\"download\",\"transfers\":[\"basic\"],\"objects\":[{\"oid\":\"$oid\",\"size\":$size}]}" -L |
    python3 -c "import json,sys;print(json.load(sys.stdin)['objects'][0]['actions']['download']['href'])")
  curl -s -o "$out/$(basename "$f" | tr ' ' _)" "$url"
done
ls -la "$out"
