"""Browser test: serve dist/, open the French page, load the fixture (+ CORPUS/Reference_Blend_File.procreate if set)
and a bad file, download PSD, PNG, JPG, ORA, layers ZIP and check them with psd-tools / Pillow.
Usage: python3 build.py && python3 tests/e2e.py"""
import os, io, threading, http.server, functools, zipfile, tempfile, xml.etree.ElementTree as ET
from playwright.sync_api import sync_playwright
from psd_tools import PSDImage
from PIL import Image, ImageChops, ImageStat
here = os.path.dirname(os.path.abspath(__file__)); root = os.path.join(here, '..', 'dist')
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(http.server.SimpleHTTPRequestHandler, directory=root))
threading.Thread(target=srv.serve_forever, daemon=True).start()
port = srv.server_address[1]
fx = [os.path.join(here, 'fixtures', 'Mask_Test_File.procreate')]
corpus = os.environ.get('CORPUS')
if corpus: fx.append(os.path.join(corpus, 'Reference_Blend_File.procreate'))
bad = os.path.join(tempfile.mkdtemp(), 'drawing.procreate'); open(bad, 'wb').write(b'PK\3\4' + b'\0' * 500)
errors = []
def diff(a, b):
    def white(i):
        i = i.convert('RGBA'); w = Image.new('RGBA', i.size, (255, 255, 255, 255)); w.alpha_composite(i); return w.convert('RGB')
    a = white(a); b = white(b).resize(a.size)
    return sum(ImageStat.Stat(ImageChops.difference(a, b)).mean) / 3
with sync_playwright() as p:
    br = p.chromium.launch(); pg = br.new_page(accept_downloads=True)
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(f'http://127.0.0.1:{port}/fr/')
    assert 'Procreate' in pg.title() and pg.locator('html').get_attribute('lang') == 'fr'
    pg.set_input_files('#pick', [bad] + fx)
    pg.wait_for_selector(f'.file >> nth={len(fx)}')
    pg.wait_for_function(f"document.querySelectorAll('.file button[data-k=psd]').length === {len(fx)}")
    files = pg.locator('.file')
    assert 'Impossible de lire' in files.nth(0).inner_text()
    f = files.nth(1)
    assert '2048 × 2048 px' in f.inner_text() and '1 calques' in f.inner_text(), f.inner_text()
    def get(k, file=f, timeout=120000):
        with pg.expect_download(timeout=timeout) as d: file.locator(f'button[data-k={k}]').click()
        return d.value
    d = get('psd'); assert d.suggested_filename == 'Mask_Test_File.psd'
    psd = PSDImage.open(d.path())
    names = [l.name for l in psd.descendants()]
    assert psd.size == (2048, 2048) and names == ['Background color', 'Layer 1'], (psd.size, names)
    assert psd[1].has_mask() and psd.image_resources.get_data(1039)
    d = get('png'); png = Image.open(d.path()); assert png.size == (2048, 2048), png.size
    d = get('jpg'); assert Image.open(d.path()).format == 'JPEG'
    d = get('ora'); z = zipfile.ZipFile(d.path())
    assert z.namelist()[0] == 'mimetype' and z.read('mimetype') == b'image/openraster' and z.testzip() is None
    st = ET.fromstring(z.read('stack.xml')); srcs = [l.get('src') for l in st.iter('layer')]
    assert len(srcs) == 2 and all(s in z.namelist() for s in srcs), srcs
    assert Image.open(z.open('mergedimage.png')).size == (2048, 2048)
    d = get('zip'); z = zipfile.ZipFile(d.path()); assert sorted(z.namelist()) == ['001 Layer 1.png', '002 Background color.png'], z.namelist()
    if corpus:
        g = files.nth(2)
        assert '53 calques' in g.inner_text(), g.inner_text()
        psd = PSDImage.open(get('psd', g).path())
        assert psd.size == (2118, 1836) and len([l for l in psd.descendants() if l.is_group()]) == 26
        merged = psd.topil(apply_icc=False)  # raw merged pixels
        png = Image.open(get('png', g).path()); assert png.size == (2118, 1836)
        assert diff(png, merged) < 0.5, diff(png, merged)
    pg.goto(f'http://127.0.0.1:{port}/'); assert pg.locator('html').get_attribute('lang') == 'en'
    for l in ('de', 'it', 'nl'): pg.goto(f'http://127.0.0.1:{port}/{l}/'); assert pg.locator('html').get_attribute('lang') == l
    # a guide page carries the same working converter widget, with its strings in its language
    pg.goto(f'http://127.0.0.1:{port}/de/procreate-datei-in-photoshop-oeffnen/')
    assert pg.locator('html').get_attribute('lang') == 'de' and 'Photoshop' in pg.locator('h1').inner_text()
    pg.set_input_files('#pick', fx[:1]); pg.wait_for_selector('.file button[data-k=psd]')
    assert 'Ebenen' in pg.locator('.file').first.inner_text()
    with pg.expect_download() as d: pg.locator('.file button[data-k=psd]').first.click()
    assert PSDImage.open(d.value.path()).size == (2048, 2048)
    pg.goto(f'http://127.0.0.1:{port}/'); assert pg.locator('footer nav.guides a').count() >= 9
    br.close()
assert not errors, errors
print('e2e ok', len(fx), 'files')
