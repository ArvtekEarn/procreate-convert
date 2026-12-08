"""Build the static site into dist/: one page per language from web/template.html + i18n/*.json.
Usage: python3 build.py [base_url]   (base_url ends with /, used for canonical, hreflang and sitemap)"""
import json, glob, os, shutil, sys, html
here = os.path.dirname(os.path.abspath(__file__))
BASE = sys.argv[1] if len(sys.argv) > 1 else 'https://arvtekearn.github.io/procreate-convert/'
REPO = 'https://github.com/ArvtekEarn/procreate-convert'
NAMES = {'en': 'EN', 'fr': 'FR', 'de': 'DE', 'it': 'IT', 'nl': 'NL'}
dist = os.path.join(here, 'dist')
shutil.rmtree(dist, ignore_errors=True)
os.makedirs(os.path.join(dist, 'lib'))
for f in glob.glob(os.path.join(here, 'lib', '*.js')): shutil.copy(f, os.path.join(dist, 'lib'))
shutil.copy(os.path.join(here, 'web', 'app.js'), dist)
tpl = open(os.path.join(here, 'web', 'template.html'), encoding='utf-8').read()
langs = [json.load(open(os.path.join(here, 'i18n', f'{l}.json'), encoding='utf-8')) for l in NAMES]
hreflang = '\n'.join(f'<link rel="alternate" hreflang="{d["lang"]}" href="{BASE}{d["path"]}">' for d in langs)
hreflang += f'\n<link rel="alternate" hreflang="x-default" href="{BASE}">'
for d in langs:
    depth = d['path'].count('/')
    root = '../' * depth
    nav = ' '.join(f'<a href="{root}{o["path"]}"{" aria-current=\"page\"" if o is d else ""} hreflang="{o["lang"]}">{NAMES[o["lang"]]}</a>' for o in langs)
    ld = {'@context': 'https://schema.org', '@type': 'WebApplication', 'name': d['h1'], 'url': BASE + d['path'],
          'applicationCategory': 'DesignApplication', 'operatingSystem': 'Any', 'inLanguage': d['lang'],
          'offers': {'@type': 'Offer', 'price': '0', 'priceCurrency': 'EUR'}, 'description': d['desc']}
    out = tpl
    rep = {'hreflang': hreflang, 'nav': nav, 'root': root, 'base_url': BASE, 'repo_url': REPO,
           'strings': json.dumps(d, ensure_ascii=False).replace('</', '<\\/'), 'ldjson': json.dumps(ld, ensure_ascii=False).replace('</', '<\\/')}
    for k, v in d.items():
        if k not in rep: rep[k] = html.escape(v, quote=True)
    for k, v in rep.items(): out = out.replace('{{' + k + '}}', v)
    assert '{{' not in out, out[out.index('{{'):][:40]
    os.makedirs(os.path.join(dist, d['path']), exist_ok=True)
    open(os.path.join(dist, d['path'], 'index.html'), 'w', encoding='utf-8').write(out)
open(os.path.join(dist, 'robots.txt'), 'w').write(f'User-agent: *\nAllow: /\nSitemap: {BASE}sitemap.xml\n')
urls = ''.join(f'<url><loc>{BASE}{d["path"]}</loc></url>' for d in langs)
open(os.path.join(dist, 'sitemap.xml'), 'w').write(f'<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{urls}</urlset>\n')
open(os.path.join(dist, '.nojekyll'), 'w').close()
print('built', dist, [d['lang'] for d in langs])
