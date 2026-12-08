"""SEO check of the built site: every page in dist/ has a unique title, h1 and meta description, a canonical link to
itself, hreflang alternates that are reciprocal, point to built pages and include x-default; every page is in the
sitemap and every sitemap URL is a built page. With --live, also fetch every sitemap URL from the live site (expects 200).
Usage: python3 build.py && python3 tests/seo_check.py [--live]"""
import os, re, sys, glob, html, urllib.request, xml.etree.ElementTree as ET
here = os.path.dirname(os.path.abspath(__file__)); dist = os.path.join(here, '..', 'dist')
sm = ET.parse(os.path.join(dist, 'sitemap.xml')).getroot()
urls = [e.text for e in sm.iter('{http://www.sitemaps.org/schemas/sitemap/0.9}loc')]
base = urls[0]
assert base.endswith('/') and all(u.startswith(base) for u in urls), base
pages = {}
for f in sorted(glob.glob(os.path.join(dist, '**', 'index.html'), recursive=True)):
    rel = os.path.relpath(os.path.dirname(f), dist).replace(os.sep, '/')
    pages[base + ('' if rel == '.' else rel + '/')] = open(f, encoding='utf-8').read()
err = []
assert len(urls) == len(set(urls)), 'duplicate sitemap URL'
if set(urls) != set(pages): err.append(f'sitemap vs pages: {set(urls) ^ set(pages)}')
one = lambda pat, s: [html.unescape(m) for m in re.findall(pat, s, re.S)]
seen = {'title': {}, 'h1': {}, 'desc': {}}
alt = {}
for u, s in pages.items():
    t = one(r'<title>(.*?)</title>', s); h = one(r'<h1>(.*?)</h1>', s); d = one(r'<meta name="description" content="(.*?)">', s)
    c = one(r'<link rel="canonical" href="(.*?)">', s); lang = one(r'<html lang="(.*?)">', s)
    for k, v in (('title', t), ('h1', h), ('desc', d)):
        if len(v) != 1 or not v[0].strip(): err.append(f'{u}: {k} {v}'); continue
        if v[0] in seen[k]: err.append(f'{u}: same {k} as {seen[k][v[0]]}')
        seen[k][v[0]] = u
    if c != [u]: err.append(f'{u}: canonical {c}')
    a = dict(re.findall(r'<link rel="alternate" hreflang="(.*?)" href="(.*?)">', s))
    alt[u] = a
    if 'x-default' not in a: err.append(f'{u}: no x-default')
    if lang and a.get(lang[0]) != u: err.append(f'{u}: hreflang {lang[0]} is not self ({a.get(lang[0])})')
    for hl, href in a.items():
        if not re.fullmatch(r'[a-z]{2}(-[A-Z]{2})?|x-default', hl): err.append(f'{u}: bad hreflang {hl}')
        if href not in pages: err.append(f'{u}: hreflang {hl} -> missing {href}')
for u, a in alt.items():  # reciprocal
    for hl, href in a.items():
        if hl != 'x-default' and href in alt and alt[href] != a: err.append(f'{u}: alternates differ from {href}')
if '--live' in sys.argv:
    for u in urls + [base + 'sitemap.xml', base + 'robots.txt']:
        try: code = urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'seo-check'}), timeout=20).status
        except Exception as e: code = getattr(e, 'code', str(e))
        if code != 200: err.append(f'live {u}: {code}')
for e in err: print('FAIL', e)
print('seo', 'ok' if not err else 'FAILED', len(pages), 'pages', '(live checked)' if '--live' in sys.argv else '')
sys.exit(1 if err else 0)
