// Bilens laddplan (0.69.0): Tibbers planerade laddtider, bilens riktiga procent och avresetiderna.
// Delas av laddboxsidan, EV6-sidan och översikten. Entiteterna står i config.json under charger.plan.
(() => {
  'use strict';
  const HOUR = 3600e3;
  const nf = (v, d = 1) => v == null || !Number.isFinite(+v) ? '–' : (+v).toLocaleString('sv-SE', { minimumFractionDigits: d, maximumFractionDigits: d });
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const n = v => v != null && v !== '' && Number.isFinite(+v) ? +v : null;
  const hm = t => new Date(t).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
  const dayStart = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const DAYN = ['mån', 'tis', 'ons', 'tors', 'fre', 'lör', 'sön'];

  // "i dag", "i morgon", veckodag inom en vecka, annars datum
  function dayName(t) {
    const d = Math.round((dayStart(t) - dayStart(Date.now())) / (24 * HOUR));
    return d === 0 ? 'i dag' : d === 1 ? 'i morgon' : new Date(t).toLocaleDateString('sv-SE', d > 1 && d < 7 ? { weekday: 'long' } : { day: 'numeric', month: 'short' });
  }
  // Ett slut vid midnatt hör till dagen före och skrivs 24:00
  const end = t => { const s = hm(t); return s === '00:00' ? '24:00' : s; };
  function span(a, b) {
    const da = dayName(a), db = dayName(b - 1);
    return da === db || b - a < 12 * HOUR ? `${da} ${hm(a)}–${end(b)}` : `${da} ${hm(a)} – ${db} ${end(b)}`;
  }

  // Läser allt ur strömmens tillstånd. C = config.charger, st = funktion som ger ett tillstånd eller undefined.
  function read(C, st) {
    const P = (C && C.plan) || {}, now = Date.now(), val = id => { const s = st(id); return s ? n(s.state) : null; };
    const s = st(P.schedule), a = (s && s.attributes) || {}, limit = val(P.limit);
    // Tibber får bilens nivå + (100 − laddgränsen), så att bilen ser full ut vid gränsen. Räknas tillbaka här.
    const real = v => v == null || limit == null ? null : Math.max(0, Math.min(100, v - (100 - limit)));
    // Tillståndet är unknown när inget är planerat, så bara unavailable (eller ingen lista) betyder att det inte går att läsa
    const periods = !s || s.state === 'unavailable' || !Array.isArray(a.perioder) ? null
      : a.perioder.map(p => ({ a: Date.parse(p.start), b: Date.parse(p.end), kwh: n(p.kwh), cost: n(p.kostnad), from: real(n(p.fran_pct)), to: real(n(p.till_pct)) }))
        .filter(p => p.b > p.a && p.b > now).sort((x, y) => x.a - y.a);
    const pa = (st(P.price) || {}).attributes || {}, prices = [], t0 = dayStart(now), t1 = dayStart(t0 + 36 * HOUR);
    // Kvartspriser från midnatt, i kr/kWh med nät och skatt
    const add = (list, from) => (Array.isArray(list) ? list : []).forEach((v, i) => { if (n(v) != null) prices.push({ a: from + i * HOUR / 4, b: from + (i + 1) * HOUR / 4, v: n(v) }); });
    add(pa.today, t0); if (pa.tomorrow_valid !== false) add(pa.tomorrow, t1);
    const cs = st(C && C.car_state), state = cs && !['unknown', 'unavailable', ''].includes(cs.state) ? cs.state : null;
    const plugged = state ? state !== 'Idle' : (st(C && C.connected) || {}).state === 'on';
    const kwh = val(C && C.session_kwh), sum = k => periods && periods.length && periods.every(p => p[k] != null) ? periods.reduce((x, p) => x + p[k], 0) : null;
    return { now, plugged, periods, prices, limit, real, live: state === 'Charging', off: !!periods && a.smart_laddning != null && a.smart_laddning !== 'on',
      kwh: sum('kwh'), tibber: sum('cost'), cost: cost(periods, prices), hours: (periods || []).reduce((x, p) => x + p.b - p.a, 0) / HOUR,
      unstarted: !!P.schedule && plugged && state !== 'Charging' && state !== 'Error' && (kwh ?? 0) < 0.05 };
  }
  // Energin jämnt fördelad över perioden gånger kvartspriset. Null om priserna inte täcker allt.
  function cost(periods, prices) {
    if (!periods || !periods.length) return null;
    let kr = 0;
    for (const p of periods) {
      let sum = 0, cov = 0;
      for (const q of prices) { const ms = Math.min(p.b, q.b) - Math.max(p.a, q.a); if (ms > 0) { cov += ms; sum += ms * q.v; } }
      if (p.kwh == null || cov < p.b - p.a - 1000) return null;
      kr += sum / (p.b - p.a) * p.kwh;
    }
    return kr;
  }
  // "i morgon 03:00–06:43", "laddar nu till 18:20" eller "3 perioder, …"
  function when(d) {
    const ps = d.periods || []; if (!ps.length) return '';
    const f = ps[0], l = ps[ps.length - 1], rest = ps.length - 1;
    if (f.a > d.now) return rest ? `${ps.length} perioder, ${span(f.a, l.b)}` : span(f.a, f.b);
    const t = `${d.live ? 'laddar nu till' : 'planerad nu till'} ${end(f.b)}`;
    return !rest ? t : `${t}, ${rest === 1 ? `sedan ${span(l.a, l.b)}` : `${rest} perioder till, klart ${dayName(l.b - 1)} ${end(l.b)}`}`;
  }
  const starts = d => { const f = (d.periods || [])[0]; return !f ? '' : f.a > d.now ? `${dayName(f.a)} ${hm(f.a)}` : ''; };

  // ---------- Grid Rewards (0.71.0) ----------
  const WHY = { excess: 'överskott i elnätet', deficit: 'underskott i elnätet', shortage: 'underskott i elnätet', noVehiclesPluggedIn: 'bilen är inte inkopplad',
    noFlexVehicleFullyCharged: 'bilen är fulladdad', smartChargingDisabled: 'smartladdningen är av' };
  const ok = s => !!s && !['unknown', 'unavailable', ''].includes(s.state);
  // Läge och belopp ur Tibbers Grid Rewards. Det som inte går att läsa blir null, aldrig 0 kr.
  function reward(C, st) {
    const R = C && C.reward; if (!R) return null;
    const get = id => { const s = st(id); return ok(s) ? s : null; }, val = id => { const s = get(id); return s ? n(s.state) : null; };
    const s = get(R.state) || get(R.car_state), on = get(R.active);
    const active = s ? s.state === 'GridRewardDelivering' : !!on && on.state === 'on';
    // Under ett pass gäller hemmets orsak, annars bilens egen som är mer exakt
    const list = id => { const r = get(id); return r && r.state !== 'available' ? r.state.split(/,\s*/) : []; };
    const codes = active ? (list(R.reason).length ? list(R.reason) : list(R.car_reason)) : (list(R.car_reason).length ? list(R.car_reason) : list(R.reason));
    // Vid underskott pausar Tibber bilen, passet är alltså aktivt utan att bilen laddar
    const paused = active && !codes.includes('excess') && codes.some(c => c === 'shortage' || c === 'deficit');
    const cs = get(C.car_state), charging = !!cs && cs.state === 'Charging';
    const mode = active ? 'Aktiv' : !s ? 'Ingen kontakt' : s.state === 'GridRewardUnavailable' ? 'Inte tillgänglig' : 'Väntar';
    const ses = active ? val(R.session) : null, day = val(R.day), l = get(R.last), la = (l && l.attributes) || {};
    const last = l && n(la.reward) != null ? { kr: n(la.reward), a: Date.parse(la.start_time), b: Date.parse(la.end_time) } : null;
    const session = ses != null && ses >= 0 ? ses : null; // passet kan bli negativt när dygnets summa nollas vid midnatt
    const sum = active ? (session != null ? `+${nf(session, 2)} kr` : '') : day != null && (day || mode !== 'Inte tillgänglig') ? `${nf(day, 2)} kr idag` : '';
    return { active, paused, mode, session, day, month: val(R.month), last, why: [...new Set(codes.map(c => WHY[c] || c))].join(', '),
      doing: paused ? 'Tibber pausar bilen' : active && charging ? 'Bilen laddar' : '', line: [paused ? 'Aktiv, bilen pausas' : mode, sum].filter(Boolean).join(' · ') };
  }
  // "24 dec. 08:43–09:14 · 31 min"
  function lastText(l) {
    if (!l || !(l.b > l.a)) return '';
    const m = Math.round((l.b - l.a) / 60000);
    return `${new Date(l.a).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' })} ${hm(l.a)}–${hm(l.b)} · ${m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`}`;
  }

  // ---------- Avresetider ----------
  // "HH:MM", eller '' när ingen tid är satt. Integrationen räknar 00:00 som ingen tid.
  const depTime = s => { const m = /^(\d\d:\d\d)/.exec((s && s.state) || ''); return m && m[1] !== '00:00' ? m[1] : ''; };
  function nextDep(C, st) {
    const ids = ((C && C.plan) || {}).departures || [], now = new Date(), t0 = dayStart(now), cur = hm(now);
    for (let i = 0; i <= 7; i++) {
      const noon = new Date(t0); noon.setDate(noon.getDate() + i); noon.setHours(12);
      const v = depTime(st(ids[(noon.getDay() + 6) % 7]));
      if (v && (i || v > cur)) return `${dayName(noon.getTime())} ${v}`;
    }
    return '';
  }
  function depSummary(times) {
    const g = [];
    times.forEach((v, i) => { const l = g[g.length - 1]; if (l && l.v === v) l.to = i; else g.push({ v, from: i, to: i }); });
    return g.filter(x => x.v).map(x => `${DAYN[x.from]}${x.to > x.from ? `–${DAYN[x.to]}` : ''} ${x.v}`).join(', ');
  }

  // ---------- Diagram ----------
  // Laddnivån överst, elpriset per timme under, på samma tidsaxel från nu. Bredden ges i pixlar så att texten aldrig trycks ihop.
  function chart(d, W, hover) {
    const ps = d.periods, last = ps[ps.length - 1], L = 30, R = 6, T0 = 18, T1 = 46, B0 = 62, B1 = 176, H = 196;
    const t0 = d.now, t1 = Math.max(last.b, d.prices.length ? d.prices[d.prices.length - 1].b : 0);
    const x = t => L + Math.max(0, Math.min(t1 - t0, t - t0)) / (t1 - t0) * (W - L - R), f = v => v.toFixed(1);
    const hrs = [];
    const h0 = new Date(t0); h0.setMinutes(0, 0, 0);
    for (let h = h0.getTime(); h < t1; h += HOUR) {
      const q = d.prices.filter(p => p.a < h + HOUR && p.b > h), o = { h, v: q.length ? q.reduce((s, p) => s + p.v, 0) / q.length : null, kwh: 0, from: null, to: null, cuts: [] };
      for (const p of ps) {
        const a = Math.max(h, p.a), b = Math.min(h + HOUR, p.b); if (b <= a) continue;
        const at = t => p.from + (p.to - p.from) * (t - p.a) / (p.b - p.a);
        o.cuts.push([a, b]); o.kwh = p.kwh == null || o.kwh == null ? null : o.kwh + p.kwh * (b - a) / (p.b - p.a);
        if (p.from != null && p.to != null) { o.from ??= at(a); o.to = at(b); }
      }
      hrs.push(o);
    }
    let g = '';
    for (const p of ps) g += `<rect class="lp-band" x="${f(x(p.a))}" y="${T0 - 4}" width="${f(Math.max(1, x(p.b) - x(p.a)))}" height="${B1 - T0 + 4}"/>`;
    const vals = hrs.map(o => o.v).filter(v => v != null);
    if (vals.length) {
      const hi0 = Math.max(0, ...vals), lo = Math.min(0, ...vals), step = [.1, .2, .5, 1, 2, 5, 10].find(s => (hi0 - lo) / s <= 4) || 20;
      const hi = Math.max(hi0, lo < 0 ? 0 : step), y = v => B1 - (v - lo) / (hi - lo) * (B1 - B0);
      for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + 1e-9; i++) { const v = i * step || 0; g += `<line class="${i ? 'gl' : 'zero'}" x1="${L}" x2="${W - R}" y1="${f(y(v))}" y2="${f(y(v))}"/><text class="ax" x="${L - 5}" y="${f(y(v) + 3)}" text-anchor="end">${nf(v, step < 1 ? 1 : 0)}</text>`; }
      const gap = (W - L - R) * HOUR / (t1 - t0) > 5 ? 1 : 0;
      for (const o of hrs) {
        if (o.v == null) continue;
        const a = x(o.h) + (o.h > t0 ? gap / 2 : 0), b = x(o.h + HOUR) - gap / 2, y0 = Math.min(y(0), y(o.v)), hh = Math.max(1, Math.abs(y(o.v) - y(0)));
        const bar = (c, p, q) => q - p > .05 ? `<rect class="lp-bar${c}" x="${f(p)}" y="${f(y0)}" width="${f(q - p)}" height="${f(hh)}"/>` : '';
        let from = a;
        for (const [p, q] of o.cuts) { const xa = Math.max(a, x(p)), xb = Math.min(b, x(q)); g += bar('', from, xa) + bar(' car', xa, xb); from = Math.max(from, xb); }
        g += bar('', from, b);
      }
    } else g += `<line class="zero" x1="${L}" x2="${W - R}" y1="${B1}" y2="${B1}"/>`;
    // Midnatt och klockslag
    const mids = [], px = (W - L - R) * HOUR / (t1 - t0), every = [1, 2, 3, 6, 12, 24].find(s => s * px >= 30) || 24;
    for (const o of hrs) {
      const hh = new Date(o.h).getHours(), xx = x(o.h); if (o.h <= t0 || (hh && hh % every)) continue;
      if (!hh) { mids.push(xx); g += `<line class="midn" x1="${f(xx)}" x2="${f(xx)}" y1="2" y2="${B1}"/><text class="ax day" x="${f(xx + 4)}" y="10">${new Date(o.h).toLocaleDateString('sv-SE', { weekday: 'short' })}</text>`; }
      if (xx > L + 24 && xx < W - R - 18) g += `<text class="ax" x="${f(xx)}" y="${H - 6}" text-anchor="middle">${String(hh).padStart(2, '0')}</text>`;
    }
    g += `<text class="ax" x="${W - R}" y="${H - 6}" text-anchor="end">${end(t1).slice(0, 2)}</text><text class="ax" x="${L}" y="${H - 6}">nu</text><line class="now" x1="${L}" x2="${L}" y1="4" y2="${B1 + 3}"/>`;
    // Laddnivån skalas efter planen, siffrorna står i ändarna. Gränsen är en streckad linje.
    const lv = ps.filter(p => p.from != null && p.to != null);
    if (lv.length) {
      const all = lv.flatMap(p => [p.from, p.to]).concat(d.limit ?? []), top = Math.max(...all), low = Math.min(...all, top - 20), y = v => T1 - (v - low) / (top - low) * (T1 - T0);
      const xe = Math.max(x(lv[lv.length - 1].b), L + 34), le = lv[lv.length - 1].to;
      const under = d.limit != null && le < d.limit && y(le) - y(d.limit) < 18, beside = under && W - R - xe > 36;
      if (d.limit != null) {
        g += `<line class="lp-lim" x1="${L}" x2="${W - R}" y1="${f(y(d.limit))}" y2="${f(y(d.limit))}"/>`;
        const name = `gräns ${Math.round(d.limit)} %`, len = name.length * 5.6; let at = L + 5;
        for (const [p, q] of [[xe - 32, xe], ...mids.map(m => [m, m + 24])].sort((p, q) => p[0] - q[0])) if (at < q + 6 && at + len > p - 4) at = q + 6;
        if (at + len <= W - R) g += `<text class="ax lp-limt" x="${f(at)}" y="${f(y(d.limit) - 5)}">${name}</text>`;
      }
      let prev = null, s0 = null;
      for (const p of lv) {
        const a = Math.max(p.a, t0), from = p.from + (p.to - p.from) * (a - p.a) / (p.b - p.a); s0 ??= [a, from];
        if (prev) g += `<path class="lp-lvl gap" d="M${f(x(prev.b))},${f(y(prev.to))}L${f(x(a))},${f(y(from))}"/>`;
        g += `<path class="lp-lvl" d="M${f(x(a))},${f(y(from))}L${f(x(p.b))},${f(y(p.to))}"/>`; prev = p;
      }
      const xs = x(s0[0]), room = xs - L > 36;
      g += `<text class="ax lp-pct" x="${f(room ? xs - 5 : xs + 4)}" y="${f(y(s0[1]) + (room ? 3 : 13))}" text-anchor="${room ? 'end' : 'start'}">${Math.round(s0[1])} %</text>
        <text class="ax lp-pct${under ? ' halo' : ''}" x="${f(beside ? x(lv[lv.length - 1].b) + 5 : xe)}" y="${f(y(le) + (beside ? 3 : -5))}" text-anchor="${beside ? 'start' : 'end'}">${Math.round(le)} %</text>`;
    }
    const hv = hrs.find(o => o.h === hover);
    if (hv) g += `<rect class="lp-hov" x="${f(x(hv.h))}" y="0" width="${f(x(hv.h + HOUR) - x(hv.h))}" height="${B1}"/>`;
    return { svg: `<svg viewBox="0 0 ${W} ${H}" style="height:${H}px" class="lp-svg" role="img" aria-label="Planerad laddning ${esc(when(d))}">${g}</svg>`,
      read: hv ? readout(hv) : '', hourAt: px => { const t = t0 + (px - L) / (W - L - R) * (t1 - t0) - 1, o = hrs.find(q => t >= q.h && t < q.h + HOUR); return px >= L && px <= W - R && o ? o.h : null; } };
  }
  function readout(o) {
    const two = t => String(new Date(t).getHours()).padStart(2, '0'), p = [`${new Date(o.h).toLocaleDateString('sv-SE', { weekday: 'short' })} ${two(o.h)}–${two(o.h + HOUR) === '00' ? '24' : two(o.h + HOUR)}`];
    p.push(o.v != null ? `${nf(o.v, 2)} kr/kWh` : 'pris saknas');
    if (!o.cuts.length) p.push('laddar inte');
    else { if (o.kwh != null) p.push(`${nf(o.kwh, 1)} kWh`); if (o.from != null) p.push(`${Math.round(o.from)}→${Math.round(o.to)} %`); }
    return p.join(' · ');
  }

  window.ObsLadd = { reward, lastText, read, when, starts, span, hm, dayName, chart, nextDep, depTime, depSummary };
})();
