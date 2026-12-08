"""Build the static site into dist/: one page per language from web/template.html + i18n/*.json,
plus guide pages (one per search intent and language) from i18n/routes.json, with the same template and widget.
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
langs = {l: json.load(open(os.path.join(here, 'i18n', f'{l}.json'), encoding='utf-8')) for l in NAMES}
rpath = os.path.join(here, 'i18n', 'routes.json')
routes = json.load(open(rpath, encoding='utf-8')) if os.path.exists(rpath) else {'_ui': {}}
ui = routes.pop('_ui')
esc = lambda s: html.escape(s, quote=True)

# pages: one group per intent ('' = the converter home); each group maps lang -> page dict
groups = {'': {l: dict(d, home_path=d['path']) for l, d in langs.items()}}
for key, per in routes.items():
    groups[key] = {}
    for l, r in per.items():
        d = dict(langs[l]); d.update({k: v for k, v in r.items() if k not in ('slug', 'steps')})
        d.update(path=langs[l]['path'] + r['slug'] + '/', home_path=langs[l]['path'], steps=r['steps'])
        groups[key][l] = d

def guides_html(l, root, cur):
    items = [(g[l]['path'], g[l]['h1']) for k, g in groups.items() if k and l in g]
    if not items: return ''
    links = ' · '.join(f'<a href="{root}{p}"' + (' aria-current="page"' if p == cur else '') + f'>{esc(t)}</a>' for p, t in items)
    home = f'<a href="{root}{langs[l]["path"]}">{esc(ui[l]["home"])}</a> · ' if cur != langs[l]['path'] else ''
    return f'<nav class="guides" aria-label="{esc(ui[l]["guides"])}"><strong>{esc(ui[l]["guides"])}:</strong> {home}{links}</nav>'

sitemap = []
for key, g in groups.items():
    alts = '\n'.join(f'<link rel="alternate" hreflang="{l}" href="{BASE}{d["path"]}">' for l, d in g.items())
    alts += f'\n<link rel="alternate" hreflang="x-default" href="{BASE}{g.get("en", next(iter(g.values())))["path"]}">'
    for l, d in g.items():
        root = '../' * d['path'].count('/')
        nav = ' '.join(f'<a href="{root}{(g[o] if o in g else langs[o])["path"]}"{" aria-current=\"page\"" if o == l else ""} hreflang="{o}">{NAMES[o]}</a>' for o in NAMES)
        steps = d.pop('steps', None) or [d['how_1'], d['how_2'], d['how_3']]
        ld = {'@context': 'https://schema.org', '@type': 'WebApplication', 'name': d['h1'], 'url': BASE + d['path'],
              'applicationCategory': 'DesignApplication', 'operatingSystem': 'Any', 'inLanguage': l,
              'offers': {'@type': 'Offer', 'price': '0', 'priceCurrency': 'EUR'}, 'description': d['desc']}
        rep = {'hreflang': alts, 'nav': nav, 'root': root, 'base_url': BASE, 'repo_url': REPO,
               'how_list': ''.join(f'<li>{esc(s)}</li>' for s in steps), 'guides': guides_html(l, root, d['path']),
               'strings': json.dumps(d, ensure_ascii=False).replace('</', '<\\/'), 'ldjson': json.dumps(ld, ensure_ascii=False).replace('</', '<\\/')}
        rep['home_path'] = d['home_path'] or ('' if root else './')
        for k, v in d.items():
            if k not in rep: rep[k] = esc(v)
        out = tpl
        for k, v in rep.items(): out = out.replace('{{' + k + '}}', v)
        assert '{{' not in out, out[out.index('{{'):][:40]
        os.makedirs(os.path.join(dist, d['path']), exist_ok=True)
        open(os.path.join(dist, d['path'], 'index.html'), 'w', encoding='utf-8').write(out)
        sitemap.append(BASE + d['path'])
open(os.path.join(dist, 'robots.txt'), 'w').write(f'User-agent: *\nAllow: /\nSitemap: {BASE}sitemap.xml\n')
urls = ''.join(f'<url><loc>{u}</loc></url>' for u in sitemap)
open(os.path.join(dist, 'sitemap.xml'), 'w').write(f'<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{urls}</urlset>\n')
open(os.path.join(dist, '.nojekyll'), 'w').close()
print('built', dist, list(NAMES), len(sitemap), 'pages')
