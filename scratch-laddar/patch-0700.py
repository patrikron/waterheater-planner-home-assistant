#!/usr/bin/env python3
"""Observatory 0.70.0: årets laddning (hemma, solel, borta) och rättade årssiffror.
Kör i observatory-mappen: python3 patch-0700.py <mapp med ev-charging-year-card.js>
Alla ändringar kontrolleras först; stämmer inte en enda textrad ändras ingenting."""
import os, shutil, sys

SRC, ROOT, files = sys.argv[1], os.getcwd(), {}

def rep(p, old, new):
    if p not in files:
        files[p] = open(os.path.join(ROOT, p), encoding='utf-8').read()
    n = files[p].count(old)
    if n != 1:
        sys.exit(f'STOPP: {p}: hittade {n} träffar för {old[:70]!r}. Inget är ändrat.')
    files[p] = files[p].replace(old, new)

rep('server.mjs', "// ---------- Kalender (kioskens kolumn) ----------", r"""// ---------- Årets laddning (hemma från elnätet, hemma på solel, borta) ----------
// Själva räkningen ligger i kortet (public/ev-charging-year-card.js), så att sajten och HA visar samma siffror.
await import('./public/ev-charging-year-card.js');
const EVY = globalThis.EvChargingYear, EVY_CFG = EVY.mergeConfig(CONFIG.charging_year);
const evyMonths = new Map(), evyCache = new Map();
const evyStats = (ids, a, b, period, types) => haCall({ type: 'recorder/statistics_during_period', start_time: new Date(a).toISOString(), end_time: new Date(b).toISOString(),
  statistic_ids: ids, period, types, units: { energy: 'kWh', distance: 'km' } }, 30000);
async function chargingYear(y) {
  const now = Date.now(), cur = Number(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric' }).format(now));
  if (!y) y = cur;
  if (!Number.isInteger(y) || y < Math.min(EVY_CFG.first_year, cur) || y > cur) throw Object.assign(new Error('Året finns inte'), { code: 400 });
  const hit = evyCache.get(y);
  if (hit && now - hit.at < 30 * 60 * 1000) return hit.data;
  return shared('evy|' + y, async () => {
    const months = await EVY.year(EVY_CFG, evyStats, y, { get: k => evyMonths.get(k), set: (k, v) => evyMonths.set(k, v) });
    const id = EVY_CFG.entities.charger, c = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, month: '2-digit' }).format(now) - 1;
    // Laddat hemma per månad sedan förra årets början (mätaren som inte tappade värden i april 2026)
    const h = await evyStats([id], EVY.monthStart(cur - 1, 0), now, 'month', ['change']);
    let places = [];
    try {
      const q = new URLSearchParams({ start: new Date(EVY.monthStart(y, 0)).toISOString(), end: new Date(EVY.monthStart(y + 1, 0)).toISOString() });
      const r = await fetch(`${HA_URL}/api/calendars/${encodeURIComponent(EVY_CFG.entities.away_log)}?${q}`, { headers: { Authorization: `Bearer ${HA_TOKEN}` }, signal: AbortSignal.timeout(15000) });
      if (r.ok) places = EVY.places(await r.json());
    } catch (e) { console.warn('Bortaladdning:', e.message); }
    const data = { year: y, months, places, home_months: (h[id] || []).filter(r => r.change != null).map(r => [r.start, r.change]) };
    evyCache.set(y, { at: Date.now(), data });
    return data;
  });
}

// ---------- Kalender (kioskens kolumn) ----------""")
files['server.mjs'] = files['server.mjs'].replace(", c = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, month: '2-digit' }).format(now) - 1;", ";")
rep('server.mjs', "    if (url.pathname === '/api/car') ", "    if (url.pathname === '/api/charging-year') return json(res, 200, await chargingYear(Number(url.searchParams.get('year')) || 0));\n    if (url.pathname === '/api/car') ")

rep('public/car.js', "let months = [], socPts = [], limPts = [];", "let months = [], socPts = [], limPts = [], evy = null;")
rep('public/car.js', "const hi = Math.max(1, ...rows.map(r => r[1])), k = kwh100();", "const hi = Math.max(1, ...rows.map(r => r[1]));\n    // Varje månads egen snittförbrukning, inte de senaste 30 dagarnas gånger hela året\n    const used = evy ? evy.months.reduce((s, m) => s + m.used, 0) : 0;")
rep('public/car.js', "${k ? `<span class=\"chip\">ca ${nf(year * k / 100, 0)} kWh i år</span>` : ''}", "${used ? `<span class=\"chip\">ca ${nf(Math.round(used / 10) * 10, 0)} kWh förbrukat i år</span>` : ''}")
rep('public/car.js', "    try { renderMonths(); } catch (e) { console.error(e); }\n", "    try { renderMonths(); } catch (e) { console.error(e); }\n    try { evy = await getJSON('api/charging-year'); renderMonths(); } catch (e) { console.error(e); }\n")
rep('public/car.js', "    [C, CH] = await Promise.all([getJSON('api/car'), getJSON('api/charger').catch(() => ({}))]);\n", "    [C, CH] = await Promise.all([getJSON('api/car'), getJSON('api/charger').catch(() => ({}))]);\n    $('evy').setConfig({ plain: true, url: 'api/charging-year' });\n")
rep('public/ev6.html', '  <section class="wcard" id="location"></section>', '  <section class="wcard" id="location"></section>\n  <section class="wcard full" id="charging-year"><div class="eyebrow" style="margin-bottom:10px">Årets laddning</div><ev-charging-year-card id="evy"></ev-charging-year-card></section>')
rep('public/ev6.html', '<script src="car.js"></script>', "<script src=\"ev-charging-year-card.js\"></script>\n<script src=\"car.js\"></script>")
rep('public/ev6.html', '<link rel="stylesheet" href="car.css">', '<link rel="stylesheet" href="car.css">\n<style>ev-charging-year-card{--primary-text-color:var(--text);--secondary-text-color:var(--muted);--ha-card-background:var(--panel)}</style>')

rep('public/charger.js', "let days = [], prices = [], months = [];", "let days = [], prices = [], months = [], evy = null;")
rep('public/charger.js', "${srow('Mätarställning laddbox', nf(num(C.energy_total), 0), 'kWh')}\n      ${srow('Räcker", "${evy ? srow('Varav solel i år', nf(sumY('solar'), 0), 'kWh') + srow('Laddat borta i år', 'ca ' + nf(Math.round(sumY('away') / 10) * 10, 0), 'kWh') : ''}\n      ${srow('Mätarställning laddbox', nf(num(C.energy_total), 0), 'kWh')}\n      ${srow('Räcker")
rep('public/charger.js', "    $('totals').innerHTML =", "    const sumY = k => evy.months.reduce((s, m) => s + m[k], 0);\n    // Årets egen snittförbrukning när den finns, annars de senaste 30 dagarnas\n    const yearKwh100 = evy && sumY('km') ? sumY('used') / sumY('km') * 100 : consKwh;\n    $('totals').innerHTML =")
rep('public/charger.js', "consKwh ? nf(year / consKwh * 100, 0)", "yearKwh100 ? nf(year / yearKwh100 * 100, 0)")
rep('public/charger.js', "Månader räknas från laddboxens energimätare. Negativa värden (mätaren nollställdes i april 2026) räknas som noll.</p>`", "Månader räknas från laddboxens energimätare.</p>\n      <a class=\"btn primary-link\" href=\"ev6.html#charging-year\" style=\"margin-top:12px\">Årets laddning, sol och borta →</a>`")
rep('public/charger.js', "getJSON(`api/monthly?entity=${encodeURIComponent(C.energy_total)}&months=24`).catch(() => ({ points: [] })),", "getJSON('api/charging-year').catch(() => null),")
rep('public/charger.js', "months = m.points.map(([t, v]) => [tsOf(t), v]);", "if (m) { evy = m; months = m.home_months.map(([t, v]) => [tsOf(t), v]); }")
rep('public/house.js', "const VERSION = '0.69.0';", "const VERSION = '0.70.0';")
rep('package.json', '"version": "0.69.0"', '"version": "0.70.0"')

for p, t in files.items():
    with open(os.path.join(ROOT, p), 'w', encoding='utf-8') as f:
        f.write(t)
shutil.copyfile(os.path.join(SRC, 'ev-charging-year-card.js'), os.path.join(ROOT, 'public', 'ev-charging-year-card.js'))
print('OK: 0.70.0 på plats')
