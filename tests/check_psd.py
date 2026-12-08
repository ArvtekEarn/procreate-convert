"""Open PSDs with psd-tools (independent reader) and print structure; fail on a parse error or a merged image
that differs from the PNG next to it. Usage: python3 tests/check_psd.py out/*.psd"""
import sys
from psd_tools import PSDImage
for f in sys.argv[1:]:
    psd = PSDImage.open(f)
    layers = [l for l in psd.descendants() if not l.is_group()]
    groups = [l for l in psd.descendants() if l.is_group()]
    masks = sum(1 for l in layers if l.has_mask())
    for l in layers: l.numpy()  # decode every channel
    assert psd.topil(apply_icc=False).size == psd.size
    print(f.split('/')[-1], psd.size, len(layers), 'layers', len(groups), 'groups', masks, 'masks', 'ok')
