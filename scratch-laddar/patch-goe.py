#!/usr/bin/env python3
"""goe-card: valfri energy_statistics (renare mätare för månad och år). python3 patch-goe.py <goe-card.js>"""
import re, sys
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
def rep(a, b):
    global s
    if s.count(a) != 1:
        sys.exit(f'STOPP: {s.count(a)} träffar för {a!r}. Inget är ändrat.')
    s = s.replace(a, b)
rep(' *   price_extra: 0.856  ', ' *   energy_statistics: sensor.x                 # same meter with cleaner statistics (Wh or kWh), for month and year. Optional\n *   price_extra: 0.856  ')
rep('const key = `${c.total_energy}|${c.price}|${c.price_extra}`;', 'const key = `${c.energy_statistics || c.total_energy}|${c.price}|${c.price_extra}`;')
rep('const ids = [c.total_energy, ...', 'const ids = [c.energy_statistics || c.total_energy, ...')
rep('types: i === 0 ? ["change", "state"] : ["mean"],', 'types: i === 0 ? ["change", "state"] : ["mean"],\n        ...(i === 0 ? { units: { energy: "kWh" } } : {}),')
s, n = re.subn(r'const GC_CARD_VERSION = "(\d+)\.(\d+)\.(\d+)";', lambda m: f'const GC_CARD_VERSION = "{m[1]}.{m[2]}.{int(m[3]) + 1}";', s)
if n != 1:
    sys.exit('STOPP: hittade ingen version. Inget är ändrat.')
open(p, 'w', encoding='utf-8').write(s)
print('OK', re.search(r'GC_CARD_VERSION = "([^"]+)"', s)[1])
