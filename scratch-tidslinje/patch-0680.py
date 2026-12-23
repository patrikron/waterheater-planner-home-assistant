#!/usr/bin/env python3
"""Observatory 0.68.0: sidan Tidslinje. Kör i observatory-mappen: python3 patch-0680.py <mapp med nya filer>
Alla ändringar kontrolleras först; stämmer inte en enda textrad ändras ingenting."""
import json, os, shutil, sys

SRC = sys.argv[1]
ROOT = os.getcwd()
files = {}

def load(p):
    files[p] = open(os.path.join(ROOT, p), encoding='utf-8').read()

def rep(p, old, new):
    n = files[p].count(old)
    if n != 1:
        sys.exit(f'STOPP: {p}: hittade {n} träffar för {old[:70]!r}. Inget är ändrat.')
    files[p] = files[p].replace(old, new)

for p in ('server.mjs', 'config.json', 'package.json', 'public/theme.js', 'public/house.js'):
    load(p)
if 'api/timeline' in files['server.mjs']:
    sys.exit('STOPP: 0.68.0 verkar redan vara installerad. Inget är ändrat.')

rep('server.mjs', '...collectIds(CONFIG.battery), ', '...collectIds(CONFIG.battery), ...collectIds(CONFIG.timeline), ')
rep('server.mjs', "// ---------- Dygnsvis förändring (staplar per dag) ----------", r"""// ---------- Tidslinjen (batteri, bil, varmvatten, värmepump på samma tidsaxel) ----------
// Bara mätarna i config.timeline.lanes[].stat släpps igenom, högst åtta dygn åt gången.
const TL_IDS = new Set((((CONFIG.timeline || {}).lanes) || []).map(l => l.stat).filter(id => ID_RE.test(id || '')));
const tlCache = new Map();
async function timelineStats(q) {
  const bad = m => Object.assign(new Error(m), { code: 400 });
  const ids = (q.get('ids') || '').split(',').filter(Boolean).sort();
  if (!ids.length || ids.some(id => !TL_IDS.has(id))) throw bad('Okänd mätare');
  const period = q.get('period') === 'hour' ? 'hour' : '5minute';
  const start = Number(q.get('start')), end = Number(q.get('end'));
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 8 * 86400000 || start < 1.6e12 || end > Date.now() + 86400000) throw bad('Ogiltig tid');
  const key = [ids.join(','), period, start, Math.floor(end / 60000)].join('|'), hit = tlCache.get(key);
  if (hit && Date.now() - hit.at < 2 * 60 * 1000) return hit.data;
  return shared('t|' + key, async () => {
    const data = await haCall({ type: 'recorder/statistics_during_period', start_time: new Date(start).toISOString(), end_time: new Date(end).toISOString(),
      statistic_ids: ids, period, types: ['mean', 'change'], units: { energy: 'kWh', power: 'W' } });
    if (tlCache.size > 40) tlCache.clear();
    tlCache.set(key, { at: Date.now(), data });
    return data;
  });
}

// ---------- Dygnsvis förändring (staplar per dag) ----------""")
rep('server.mjs', "    if (url.pathname === '/api/car') ", "    if (url.pathname === '/api/timeline') return json(res, 200, CONFIG.timeline || {});\n    if (url.pathname === '/api/timeline/stats') return json(res, 200, await timelineStats(url.searchParams));\n    if (url.pathname === '/api/car') ")

rep('public/theme.js', "    var minor = side.querySelector('.nav-item.minor');\n    side.insertBefore(a, minor || null);", """    var minor = side.querySelector('.nav-item.minor');
    side.insertBefore(a, minor || null);
    // Tidslinjen ligger direkt efter Batteri (0.68.0)
    var batt = side.querySelector('[data-page=batteri]');
    if (batt && !side.querySelector('[data-page=tidslinje]')) {
      var tl = document.createElement('a');
      tl.className = 'nav-item'; tl.href = 'tidslinje.html'; tl.setAttribute('data-page', 'tidslinje'); tl.title = 'Tidslinje';
      if (document.body.getAttribute('data-page') === 'tidslinje') tl.setAttribute('aria-current', 'page');
      tl.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4v16h16M8 7h5M11 11.5h7M8 16h4"/></svg><span>Tidslinje</span>';
      side.insertBefore(tl, batt.nextSibling);
    }""")
rep('public/house.js', "const VERSION = '0.67.0';", "const VERSION = '0.68.0';")
pkg = json.loads(files['package.json'])
if pkg.get('version') not in ('0.67.0', '0.67.1'):
    sys.exit(f"STOPP: package.json har version {pkg.get('version')}. Inget är ändrat.")
rep('package.json', f'"version": "{pkg["version"]}"', '"version": "0.68.0"')

cfg = json.loads(files['config.json'])
if 'timeline' in cfg:
    sys.exit('STOPP: config.json har redan timeline. Inget är ändrat.')
tl = open(os.path.join(SRC, 'timeline-config.json'), encoding='utf-8').read().strip()
json.loads(tl)
body = files['config.json'].rstrip()
assert body.endswith('}')
files['config.json'] = body[:-1].rstrip() + ',\n  "timeline": ' + tl.replace('\n', '\n  ') + '\n}\n'
new = json.loads(files['config.json'])
if {k: v for k, v in new.items() if k != 'timeline'} != cfg:
    sys.exit('STOPP: config.json skulle ändras på fel sätt. Inget är ändrat.')

for p, t in files.items():
    with open(os.path.join(ROOT, p), 'w', encoding='utf-8') as f:   # samma inod: config.json är monterad i containern
        f.write(t)
for n in ('tidslinje.html', 'tidslinje.js', 'load-timeline-card.js'):
    shutil.copyfile(os.path.join(SRC, n), os.path.join(ROOT, 'public', n))
print('OK: 0.68.0 på plats')
