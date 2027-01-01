// Hembatteriets plan (0.72.0): vad HA-integrationen Batteriplaneraren tänker göra timme för timme.
// Delas av batterisidan och översikten/kiosken. Entiteten står i config.json under battery.planner och house.battery.planner.
// Bara visning. Tiderna skrivs med samma funktioner som bilens laddplan (laddplan.js laddas före).
(() => {
  'use strict';
  const HOUR = 3600e3, MIN_KWH = 0.05; // samma gräns som integrationen har för en timme som laddar
  const PL = window.ObsLadd;
  const nf = (v, d = 1) => v == null || !Number.isFinite(+v) ? '–' : (+v).toLocaleString('sv-SE', { minimumFractionDigits: d, maximumFractionDigits: d });
  const n = v => v != null && v !== '' && typeof v !== 'boolean' && Number.isFinite(+v) ? +v : null;
  const two = t => String(new Date(t).getHours()).padStart(2, '0');
  const dead = s => !s || ['unknown', 'unavailable', ''].includes(s.state);
  const sum = (rows, k) => rows.every(r => r[k] != null) ? rows.reduce((a, r) => a + r[k], 0) : null;
  // Hela timmar skrivs utan minuter: "i morgon 20–24"
  const span = (a, b) => PL.span(a, b).replace(/(\d\d):00/g, '$1');
  const HAND = { stop: 'Stoppat för hand', use: 'Används för hand', charge: 'Laddar billigt för hand' };

  // Växelriktaren kopplar ifrån batteriet när det sover: effekten blir unknown, eller står kvar på sitt sista värde
  // medan spänningen faller till ca 23 V (vaket ca 74 V). B = config.battery eller config.house.battery.
  function asleep(B, st) {
    const p = st(B.power), v = st(B.voltage), volt = v ? n(v.state) : null;
    return !!(p && p.state === 'unknown') || (volt != null && volt < (+B.sleep_voltage || 50) && !!p && p.state !== 'unavailable');
  }

  // Null när sensorn saknas eller inte går att läsa. st = funktion som ger ett tillstånd eller undefined.
  function read(B, st) {
    const s = B && B.planner ? st(B.planner) : null;
    if (!s || s.state === 'unavailable') return null;
    const a = s.attributes || {}, now = Date.now(), C = a.styrning || {}, cmd = C.nu || {};
    const pct = n(a.riktig_laddniva), kwh = n(a.riktig_energi_kwh);
    // soc_end är kWh. Integrationen räknar energin som procent gånger storleken, så kvoten ger storleken tillbaka.
    // Vid några få procent slår avrundningen igenom, då gäller storleken i config.
    const cap = pct >= 5 && kwh > 0 ? kwh / pct * 100 : +B.capacity_kwh || null;
    const rows = (Array.isArray(a.plan) ? a.plan : []).map(r => {
      const t = Date.parse(r.start), g = n(r.grid_charge), so = n(r.solar_charge), l = n(r.to_load), ut = n(r.to_grid), price = n(r.price);
      const add = (x, y) => x == null && y == null ? null : (x || 0) + (y || 0), inn = add(g, so), out = add(l, ut);
      return { a: t, b: t + HOUR, price, grid: g, sun: so, sold: ut, inn, out, end: n(r.soc_end), cost: g == null ? null : g === 0 ? 0 : price == null ? null : g * price,
        // saknas energin får åtgärden avgöra
        kind: inn > MIN_KWH && inn >= (out || 0) ? 'in' : out > MIN_KWH ? 'out' : inn == null && r.action === 'charge' ? 'in' : out == null && r.action === 'discharge' ? 'out' : null };
    }).filter(r => Number.isFinite(r.a) && r.b > now).sort((x, y) => x.a - y.a);
    // Timmar i följd som gör samma sak blir ett pass
    const passes = [];
    for (const r of rows) {
      const p = passes[passes.length - 1];
      if (r.kind && p && p.kind === r.kind && p.b === r.a) { p.rows.push(r); p.b = r.b; } else if (r.kind) passes.push({ kind: r.kind, a: r.a, b: r.b, rows: [r] });
    }
    for (const p of passes) Object.assign(p, { kwh: sum(p.rows, p.kind === 'in' ? 'inn' : 'out'), sun: sum(p.rows, 'sun'), grid: sum(p.rows, 'grid'), sold: sum(p.rows, 'sold'), cost: sum(p.rows, 'cost'), end: p.rows[p.rows.length - 1].end });
    const L = a.senaste_laddning;
    return { now, state: dead(s) ? null : s.state, rows, passes, cap, pct, kwh, since: a.riktig_laddniva_senast ? Date.parse(a.riktig_laddniva_senast) : null,
      shadow: a.lage === 'skugga', control: a.lage === 'styr', reason: cmd.reason || '', error: C.fel || '', hand: HAND[C.for_hand] || (C.for_hand ? 'Styrs för hand' : ''),
      today: n(a.riktig_besparing_idag), month: n(a.riktig_besparing_manad), fcToday: n(a.beraknad_besparing_idag), fcTomorrow: n(a.beraknad_besparing_imorgon),
      last: L && Number.isFinite(Date.parse(L.fran)) && Number.isFinite(Date.parse(L.till)) ? { a: Date.parse(L.fran), b: Date.parse(L.till), kwh: n(L.kwh), grid: n(L.nat_kwh), sun: n(L.sol_kwh), loss: n(L.forlust_kwh), cost: n(L.kostnad_kr), per: n(L.kr_per_kwh), live: !!L.pagar } : null };
  }

  const pctOf = (d, kwh) => kwh == null || !d.cap ? null : Math.max(0, Math.min(100, kwh / d.cap * 100));
  const level = (d, kwh) => { const p = pctOf(d, kwh); return p != null ? `${Math.round(p)} %` : kwh == null ? '–' : `${nf(kwh, 1)} kWh`; };
  // Orsaken ensam när den redan börjar med läget: "Laddar 7,2 kWh från nätet"
  const status = d => { const s = d.state || '', r = d.reason; return s && r.toLowerCase().startsWith(s.toLowerCase()) ? r.charAt(0).toUpperCase() + r.slice(1) : [s, r].filter(Boolean).join(', '); };
  // "14:05", med dag om det inte var i dag
  const stamp = t => new Date(t).toDateString() === new Date().toDateString() ? PL.hm(t) : `${PL.dayName(t)} ${PL.hm(t)}`;
  // "Laddar", "Laddar från solen", "Säljer" eller "Ger huset"
  const verb = p => p.kind === 'in' ? (p.sun > MIN_KWH && !(p.grid > MIN_KWH) ? 'Laddar från solen' : 'Laddar') : p.sold != null && p.kwh != null && p.sold > p.kwh / 2 ? 'Säljer' : 'Ger huset';
  const when = (d, p) => p.a <= d.now ? `nu till ${two(p.b) === '00' ? '24' : two(p.b)}` : span(p.a, p.b);
  // Till batterirutan, som inte får bli högre än förut: under den ligger garagets temperatur i fotot.
  // mode = vad batteriet gör nu ('in', 'out' eller null). row byter ut raden med dagens kWh, event båda raderna när batteriet vilar.
  // Null i skuggläge: då styr planen inte batteriet.
  function next(d, mode) {
    if (!d || !d.control) return null;
    if (d.error) return { row: 'Styrningen har fel' };
    const kwh = p => p.kwh == null ? '' : `, ${nf(p.kwh, 1)} kWh`, f = d.passes[0];
    if (mode) return f && f.kind === mode && f.a <= d.now ? { row: when(d, f).replace('nu ', '') + kwh(f) } : null;
    const p = d.passes.find(q => q.a > d.now);
    // Klockslagen bryts inte mitt itu i den smala rutan
    return p ? { event: `${verb(p)} ${when(d, p).replace('–', '⁠–⁠')}${kwh(p)}` } : null;
  }

  // ---------- Diagram ----------
  // Laddnivån överst, energin in och ut i mitten och elpriset underst, på samma tidsaxel. Bredden ges i pixlar.
  function chart(d, W, hover) {
    const rows = d.rows, L = 34, R = 8, S0 = 18, S1 = 70, E0 = 90, E1 = 162, P0 = 182, P1 = 246, H = 266;
    const t0 = rows[0].a, t1 = rows[rows.length - 1].b, px = (W - L - R) * HOUR / (t1 - t0);
    const x = t => L + (t - t0) / (t1 - t0) * (W - L - R), f = v => v.toFixed(1), gap = px > 5 ? 1 : 0;
    const line = (y, c) => `<line class="${c}" x1="${L}" x2="${W - R}" y1="${f(y)}" y2="${f(y)}"/>`, lab = (y, t) => `<text class="ax" x="${L - 5}" y="${f(y + 3)}" text-anchor="end">${t}</text>`;
    const steps = (span, max) => [.1, .2, .5, 1, 2, 5, 10, 20, 50].find(s => span / s <= max) || 100;
    let g = '';
    // Midnatt och klockslag
    const every = [1, 2, 3, 6, 12, 24].find(s => s * px >= 30) || 24;
    for (const r of rows) {
      const h = new Date(r.a).getHours(), xx = x(r.a);
      if (!h && r.a > t0) g += `<line class="midn" x1="${f(xx)}" x2="${f(xx)}" y1="2" y2="${P1}"/>${xx < W - R - 90 ? `<text class="ax day" x="${f(xx + 4)}" y="10">${new Date(r.a).toLocaleDateString('sv-SE', { weekday: 'short' })}</text>` : ''}`;
      if (h % every === 0 && xx < W - R - 24) g += `<text class="ax" x="${f(xx)}" y="${H - 6}" text-anchor="middle">${two(r.a)}</text>`;
    }
    g += `<text class="ax" x="${W - R}" y="${H - 6}" text-anchor="end">${two(t1) === '00' ? '24' : two(t1)}</text>`;
    // Laddnivån: från nivån nu till nivån i slutet av varje timme
    const top = d.cap || Math.max(1, ...rows.map(r => r.end || 0)), ys = v => S1 - Math.max(0, Math.min(top, v)) / top * (S1 - S0);
    g += line(S1, 'zero') + line(S0, 'gl') + lab(S1, '0') + lab(S0, d.cap ? '100%' : nf(top, 0));
    const pts = (d.kwh != null ? [[Math.max(d.now, t0), d.kwh]] : []).concat(rows.filter(r => r.end != null).map(r => [r.b, r.end]));
    if (pts.length > 1) {
      const path = pts.map(([t, v], i) => `${i ? 'L' : 'M'}${f(x(t))},${f(ys(v))}`).join('');
      g += `<path class="bp-area" d="${path}L${f(x(pts[pts.length - 1][0]))},${S1}L${f(x(pts[0][0]))},${S1}Z"/><path class="lp-lvl" d="${path}"/>`;
    }
    // Energin: laddning uppåt, användning nedåt från samma nollinje
    const up = Math.max(0, ...rows.map(r => r.inn || 0)), dn = Math.max(0, ...rows.map(r => r.out || 0)), es = steps(Math.max(1, up + dn), 3);
    const eu = Math.ceil(up / es - 1e-9) * es || (dn ? 0 : es), ed = Math.ceil(dn / es - 1e-9) * es, ye = v => E0 + (eu - v) / (eu + ed) * (E1 - E0);
    for (let v = -ed; v <= eu + 1e-9; v += es) { const q = Math.abs(v) < 1e-9 ? 0 : v; g += line(ye(q), q ? 'gl' : 'zero') + lab(ye(q), nf(Math.abs(q), es < 1 ? 1 : 0)); }
    const rect = (r, c, y0, y1) => `<rect class="${c}" x="${f(x(r.a) + gap / 2)}" y="${f(Math.min(y0, y1))}" width="${f(Math.max(.5, px - gap))}" height="${f(Math.max(1, Math.abs(y1 - y0)))}"/>`;
    for (const r of rows) {
      if (r.inn > MIN_KWH) g += rect(r, 'b-in', ye(0), ye(r.inn));
      if (r.out > MIN_KWH) g += rect(r, 'b-out', ye(0), ye(-r.out));
    }
    // Elpriset, färgat de timmar batteriet laddar eller används
    const vals = rows.map(r => r.price).filter(v => v != null);
    if (vals.length) {
      const hi0 = Math.max(0, ...vals), lo0 = Math.min(0, ...vals), s = steps(Math.max(.1, hi0 - lo0), 3), hi = Math.ceil(hi0 / s - 1e-9) * s, lo = Math.floor(lo0 / s + 1e-9) * s || 0, yp = v => P1 - (v - lo) / (hi - lo || 1) * (P1 - P0);
      for (let v = lo; v <= hi + 1e-9; v += s) { const q = Math.abs(v) < 1e-9 ? 0 : v; g += line(yp(q), q ? 'gl' : 'zero') + lab(yp(q), nf(q, s < 1 ? 1 : 0)); }
      for (const r of rows) if (r.price != null) g += rect(r, `lp-bar${r.kind === 'in' ? ' car' : r.kind === 'out' ? ' ut' : ''}`, yp(0), yp(r.price));
    } else g += line(P1, 'zero');
    const tn = Math.max(t0, Math.min(t1, d.now));
    g += `<line class="now" x1="${f(x(tn))}" x2="${f(x(tn))}" y1="${S0 - 4}" y2="${P1}"/>`;
    for (const [y, t] of [[S0 - 6, d.cap ? 'Laddnivå' : 'Laddnivå, kWh'], [E0 - 6, 'Energi, kWh'], [P0 - 6, 'Elpris, kr/kWh']]) g += `<text class="ax bp-t" x="${W - R}" y="${y}" text-anchor="end">${t}</text>`;
    const hv = rows.find(r => r.a === hover);
    if (hv) g += `<rect class="lp-hov" x="${f(x(hv.a))}" y="0" width="${f(px)}" height="${P1}"/>`;
    return { W, svg: `<svg viewBox="0 0 ${W} ${H}" style="height:${H}px" class="lp-svg" role="img" aria-label="Batteriets plan timme för timme">${g}</svg>`,
      read: hv ? readout(d, hv) : '', hourAt: p => { const t = t0 + (p - L) / (W - L - R) * (t1 - t0), r = rows.find(q => t >= q.a && t < q.b); return r ? r.a : null; } };
  }
  function readout(d, r) {
    return [`${new Date(r.a).toLocaleDateString('sv-SE', { weekday: 'short' })} ${two(r.a)}–${two(r.b) === '00' ? '24' : two(r.b)}`, r.price == null ? 'pris saknas' : `${nf(r.price, 2)} kr/kWh`,
      r.kind === 'in' ? `laddar ${nf(r.inn, 1)} kWh` : r.kind === 'out' ? `använder ${nf(r.out, 1)} kWh` : 'väntar', `${level(d, r.end)} efteråt`].join(' · ');
  }

  window.ObsBatt = { read, asleep, next, when, verb, span, chart, level, stamp, status };
})();
