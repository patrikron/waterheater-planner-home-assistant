// Batterisidan: Growatt hembatteri + växelriktare. Laddnivå, effekt, styrning (batteri först / nät först / tidsluckor) och historik.
// Styrningen går via servern, som bara släpper igenom vitlistade entiteter och värden inom tillåtna gränser.
(() => {
  'use strict';
  const TC = n => getComputedStyle(document.documentElement).getPropertyValue('--' + n).trim() || '#888';
  const VERSION = '0.72.0';
  const $ = id => document.getElementById(id);
  let C = {}, states = {}, connected = false;

  // ---------- Hjälpare ----------
  const st = id => (id && connected) ? states[id] : undefined;
  const bad = s => !s || ['unknown', 'unavailable', ''].includes(s.state);
  function num(id) { const s = st(id); if (bad(s)) return null; const v = parseFloat(s.state); return Number.isFinite(v) ? v : null; }
  const attr = (id, k) => { const s = st(id); return s ? s.attributes[k] : undefined; };
  const on = id => { const s = st(id); return bad(s) ? null : s.state === 'on'; };
  const nf = (v, d = 1) => v == null || !Number.isFinite(+v) ? '–' : (+v).toLocaleString('sv-SE', { minimumFractionDigits: d, maximumFractionDigits: d });
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const kv = (k, v, u = '', cls = '') => `<div class="kv"><span>${k}</span><b class="${cls}">${v}${u ? `<small>${u}</small>` : ''}</b></div>`;
  const srow = (k, v, u = '') => `<div class="srow"><span>${k}</span><b>${v}${u ? `<small>${u}</small>` : ''}</b></div>`;
  const bar = (pct, cls = '') => `<div class="so-bar ${cls}"><span style="width:${Math.max(0, Math.min(100, pct || 0))}%"></span></div>`;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => t.hidden = true, 3200); }
  const tsOf = t => typeof t === 'string' ? Date.parse(t) : t;
  const kw = w => w == null ? '–' : nf(Math.abs(w) / 1000, 2);

  const PRIO = { 'Load first': 'Hus först', 'Battery first': 'Batteri först', 'Grid first': 'Nät först' };
  const PRIO_OPTS = [['Load first', 'Hus först'], ['Battery first', 'Batteri först'], ['Grid first', 'Nät först']];
  const PRIO_CLS = { 'Load first': 'p-load', 'Battery first': 'p-batt', 'Grid first': 'p-grid' };
  // Planen från Batteriplaneraren (batteriplan.js), läses en gång per omritning. Null när sensorn saknas.
  const BP = window.ObsBatt; let D = null;
  const sleeps = () => BP.asleep(C, st);
  // När batteriet sover rapporteras ingen laddnivå: då gäller den senast kända
  const socNow = () => num(C.soc) ?? (D ? D.pct : null);
  const battW = () => { const w = sleeps() ? null : num(C.power); return w == null ? null : w * (C.power_sign === -1 ? -1 : 1); };
  // kapaciteten från config (växelriktarens sensor visar fel värde), annars sensorn
  const capKwh = () => +C.capacity_kwh || num(C.capacity);
  const mode = w => w == null ? null : w > 40 ? 'in' : w < -40 ? 'out' : null;

  // ---------- Styrning ----------
  const pending = {};
  async function send(action, value, entity) {
    if (!C.controls) return;
    pending[action + entity] = { value, until: Date.now() + 30000 };
    render();
    try {
      const r = await fetch('api/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, value, entity }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || r.statusText);
    } catch (e) { delete pending[action + entity]; render(); toast('Gick inte: ' + e.message); }
  }
  const pend = (action, entity) => { const p = pending[action + entity]; return p && Date.now() < p.until ? p : null; };
  function clearPending() {
    for (const [k, p] of Object.entries(pending)) {
      if (Date.now() > p.until) { delete pending[k]; continue; }
      const m = k.match(/^(toggle|select|number)(.+)$/); if (!m) continue;
      const v = m[1] === 'toggle' ? on(m[2]) : m[1] === 'number' ? num(m[2]) : (st(m[2]) || {}).state;
      if (v === p.value) delete pending[k];
    }
  }
  const drafts = {}, timers = {};
  const limits = ent => (C.limits && C.limits[ent]) || null;
  function bump(ent, dir, step) {
    const s = st(ent); if (!s) return;
    const L = limits(ent), lo = Math.max(+s.attributes.min || 0, L ? L[0] : -Infinity), hi = Math.min(+s.attributes.max || 100, L ? L[1] : Infinity);
    const st0 = +s.attributes.step || 1, stp = step || st0;
    const base = drafts[ent] ?? (pend('number', ent) ? pend('number', ent).value : num(ent));
    if (base == null) return;
    drafts[ent] = Math.max(lo, Math.min(hi, Math.round((base + dir * stp) / st0) * st0));
    render();
    clearTimeout(timers[ent]);
    timers[ent] = setTimeout(() => { const v = drafts[ent]; delete drafts[ent]; send('number', v, ent); }, 1300);
  }
  const cur = (kind, ent) => { const p = pend(kind, ent); return p ? p.value : kind === 'toggle' ? on(ent) : kind === 'number' ? (drafts[ent] ?? num(ent)) : (st(ent) || {}).state; };
  const can = ent => C.controls && st(ent) && !bad(st(ent));
  function seg(ent, opts, cls = '') {
    const val = cur('select', ent), p = pend('select', ent);
    return `<div class="ctl-seg ${cls}">${opts.map(([v, l]) => `<button data-act="select" data-ent="${ent}" data-val="${esc(v)}" aria-pressed="${val === v}" class="${p && p.value === v ? 'pending' : ''}" ${can(ent) ? '' : 'disabled'}>${esc(l)}</button>`).join('')}</div>`;
  }
  function tgl(ent) {
    const p = pend('toggle', ent), v = cur('toggle', ent);
    return `<button class="tgl ${v ? 'on' : ''} ${p ? 'pending' : ''}" data-act="toggle" data-ent="${ent}" aria-pressed="${!!v}" ${can(ent) ? '' : 'disabled'}><i></i>${v ? 'På' : 'Av'}</button>`;
  }
  function stepper(ent, unit, step) {
    const p = pend('number', ent), v = cur('number', ent);
    return `<div class="stp"><button data-act="num" data-ent="${ent}" data-dir="-1" data-step="${step || ''}" ${can(ent) ? '' : 'disabled'} aria-label="Minska">−</button>
      <b class="${p || drafts[ent] != null ? 'pending' : ''}">${nf(v, 0)}<small>${unit}</small></b>
      <button data-act="num" data-ent="${ent}" data-dir="1" data-step="${step || ''}" ${can(ent) ? '' : 'disabled'} aria-label="Öka">+</button></div>`;
  }
  function timeSel(ent) {
    const opts = attr(ent, 'options') || [], v = cur('select', ent);
    return `<select data-ent="${ent}" ${can(ent) ? '' : 'disabled'} class="${pend('select', ent) ? 'pending' : ''}">${opts.map(o => `<option value="${esc(o)}" ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('button[data-act]'); if (!b || b.disabled) return;
    const a = b.dataset.act, ent = b.dataset.ent;
    if (a === 'num') return bump(ent, +b.dataset.dir, b.dataset.step ? +b.dataset.step : null);
    if (a === 'toggle') return send('toggle', b.getAttribute('aria-pressed') !== 'true', ent);
    if (a === 'select') return send('select', b.dataset.val, ent);
  });
  document.addEventListener('change', e => {
    const el = e.target.closest('select[data-ent]'); if (!el) return;
    send('select', el.value, el.dataset.ent);
  });

  // ---------- Hero ----------
  function renderHero() {
    const soc = socNow(), w = battW(), m = mode(w), sleep = sleeps(), min = C.min_soc ?? 10;
    const stop = num(C.bf_stop_charge), floor = num(C.gf_stop_on_grid);
    const status = m === 'in' ? `Laddar ${kw(w)} kW` : m === 'out' ? `Ger huset ${kw(w)} kW` : sleep ? 'Viloläge' : w == null ? 'Okänd effekt' : soc != null && soc <= min + 0.5 ? 'Vilar (lägsta nivå)' : 'Vilar';
    const wm = (st(C.work_mode) || {}).state, active = activeSlot();
    const img = C.image || 'foto/vaxel-batteri.png';
    $('hero').innerHTML = `
      <div class="bt-img ${m || ''}" style="--soc:${soc == null ? 0 : Math.max(0, Math.min(100, soc)) / 100}"><img src="${esc(img)}" alt="Växelriktare och batteri"><i class="lvl"></i><b class="disp">${soc == null ? '–' : Math.round(soc) + '%'}</b></div>
      <div class="hmain">
        <div class="eyebrow">Laddnivå</div>
        <div class="hbig">${soc == null ? '–' : Math.round(soc)}<small>%</small></div>
        <div class="hsub">${capKwh() ? `${soc == null ? '–' : nf(soc / 100 * capKwh(), 1)} av ${nf(capKwh(), 0)} kWh kvar · ` : ''}hälsa ${nf(num(C.soh), 0)} %</div>
        <div class="hstatus ${m === 'in' ? 'heat chg' : m === 'out' ? 'heat dis' : ''}"><i></i>${status}</div>
        <div class="hchips">
          ${wm ? `<span class="chip">Läge: ${esc(PRIO[wm] || wm)}</span>` : ''}
          ${active ? `<span class="chip info">Tidslucka ${active.i} · ${esc(PRIO[active.prio] || active.prio)} till ${esc(active.end)}</span>` : ''}
          ${(st(C.bf_grid_charge) || {}).state === 'Enabled' ? '<span class="chip warn">Laddar från nätet tillåtet</span>' : ''}
        </div>
      </div>
      <div class="hside">
        ${sleep ? kv('Effekt', 'Viloläge') : kv('Effekt', kw(w), m === 'in' ? 'kW in' : m === 'out' ? 'kW ut' : 'kW', m === 'out' ? 'sun' : '')}
        ${kv('Spänning', nf(num(C.voltage), 1), 'V')}
        ${kv('Ström', nf(num(C.current), 1), 'A')}
        ${kv('Temperatur', nf(num(C.temp), 1), '°C')}
        ${kv('Laddat idag', nf(num(C.charged_today), 1), 'kWh')}
        ${kv('Använt idag', nf(num(C.used_today), 1), 'kWh')}
      </div>
      ${soc != null ? `<div class="soc-wide"><div class="socbar bt"><span style="width:${soc}%"></span>${stop != null ? `<i style="left:${stop}%" title="Batteri först slutar ladda"></i>` : ''}<i class="min" style="left:${floor ?? min}%" title="Lägsta nivå"></i></div>
        <div class="soc-l"><span>${Math.round(soc)} % nu</span><span>lägsta ${nf(floor ?? min, 0)} %${stop != null ? ` · batteri först laddar till ${nf(stop, 0)} %` : ''}</span></div></div>` : ''}`;
  }

  // ---------- Just nu: flödet ----------
  function renderFlow() {
    const pv = num(C.pv_power), load = num(C.load_power), grid = num(C.grid_power), w = battW();
    const cell = (k, v, sub, cls) => `<div class="bt-f ${cls}"><span class="eyebrow">${k}</span><b>${v}<small>kW</small></b><em>${sub}</em></div>`;
    $('flow').innerHTML = `<div class="eyebrow">Just nu</div><h3>Vart elen tar vägen</h3><div class="bt-flow">
      ${cell('Sol', kw(pv), pv > 30 ? 'producerar' : 'ingen sol', 'sun')}
      ${cell('Huset', kw(load), 'förbrukar', '')}
      ${cell('Nätet', kw(grid), grid == null ? '–' : grid < -30 ? 'säljer' : grid > 30 ? 'köper' : 'nästan noll', grid < -30 ? 'sold' : '')}
      ${cell('Batteriet', kw(w), mode(w) === 'in' ? 'laddar' : mode(w) === 'out' ? 'ger huset' : sleeps() ? 'viloläge' : w == null ? '–' : 'vilar', mode(w) === 'in' ? 'chg' : mode(w) === 'out' ? 'dis' : '')}
    </div>${num(C.price) != null ? srow('Elpris nu (Growatt)', nf(num(C.price), 0), `öre · timme ${nf(num(C.hour_rank), 0)} av 24 i pris`) : ''}`;
  }

  // ---------- Planen ----------
  const put = (el, html) => { if (el._html !== html) { el._html = html; el.innerHTML = html; } };
  let hover = null, geom = null;
  const cap1 = s => s.charAt(0).toUpperCase() + s.slice(1);
  const kr = v => v == null ? '–' : nf(v, 2);
  function renderPlan() {
    const el = $('bplan');
    el.hidden = !C.planner; if (el.hidden) return;
    geom = null;
    const head = (h, chips = '') => `<div class="wh"><div><div class="eyebrow">Batteriplaneraren</div><h3>${esc(h)}</h3></div><div class="bp-chips">${chips}</div></div>`;
    if (!D) return put(el, head('Ingen plan just nu'));
    const chips = (D.hand ? `<span class="chip info">${esc(D.hand)}</span>` : '') + (D.shadow ? '<span class="chip warn">Skuggläge, styr inte batteriet</span>' : D.control ? '<span class="chip on">Styr batteriet</span>' : '');
    const more = (k, v, u, em, cls = '') => `<div class="kv"><span>${k}</span><b class="${cls}">${v}${u ? `<small>${u}</small>` : ''}</b>${em ? `<em>${em}</em>` : ''}</div>`;
    const money = (k, v, em) => more(k, kr(v), v == null ? '' : 'kr', em, v < 0 ? 'warnc' : '');
    const cs = getComputedStyle(el), W = Math.max(240, Math.floor(el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)));
    if (D.rows.length) geom = BP.chart(D, W, hover);
    const pass = p => `<div class="bp-pass ${p.kind}"><i></i><div><b>${esc(cap1(BP.when(D, p)))}</b><span>${BP.verb(p)} ${nf(p.kwh, 1)} kWh${p.kind === 'in' && p.sun > .05 && p.grid > .05 ? `, varav ${nf(p.sun, 1)} från solen` : ''}</span></div>
        <div class="r"><b>${p.kind === 'in' ? `${kr(p.cost)}${p.cost == null ? '' : '<small>kr</small>'}` : ''}</b><span>${BP.level(D, p.end)} efteråt</span></div></div>`;
    put(el, `${head(cap1(BP.status(D)) || 'Okänt läge', chips)}
      ${D.error ? `<div class="bp-err" role="alert"><b>Fel i styrningen</b>${esc(D.error)}</div>` : ''}
      <div class="lp-kvs bp-kvs">
        ${more('Laddnivå', nf(D.pct, 0), D.pct == null ? '' : '%', D.since ? `senast känd ${BP.stamp(D.since)}` : '')}
        ${more('Energi kvar', nf(D.kwh, 1), D.kwh == null ? '' : 'kWh')}
        ${money('Besparing i dag', D.today)}${money('Denna månad', D.month)}
        ${money('Beräknat i dag', D.fcToday)}${money('Beräknat i morgon', D.fcTomorrow)}
      </div>
      ${geom ? `<div class="lp-read ${geom.read ? 'on' : ''}">${geom.read ? esc(geom.read) : '<span><i class="car"></i>Laddar</span><span><i class="ut"></i>Används</span><span><i></i>Elpris övriga timmar</span><span><i class="lvl"></i>Laddnivå</span>'}</div>
      <div class="dchart flat">${geom.svg}</div>
      <div class="eyebrow">Planerade pass</div>
      ${D.passes.length ? `<div class="bp-list">${D.passes.map(pass).join('')}</div>` : '<p class="so-note">Batteriet väntar under hela planen.</p>'}` : '<div class="empty">Ingen plan just nu</div>'}`);
  }
  function renderLast() {
    const el = $('blast'), l = D && D.last;
    el.hidden = !l; if (!l) return;
    put(el, `<div class="wh"><div><div class="eyebrow">Senaste laddningen</div><h3>${nf(l.kwh, 1)} kWh för ${l.cost == null ? '–' : kr(l.cost) + ' kr'}</h3></div>${l.live ? '<span class="chip on">Pågår</span>' : ''}</div>
      ${srow('När', esc(cap1(BP.span(l.a, l.b))))}${srow('Från nätet', nf(l.grid, 1), l.grid == null ? '' : 'kWh')}${srow('Från solen', nf(l.sun, 1), l.sun == null ? '' : 'kWh')}
      ${srow('Förlust', nf(l.loss, 1), l.loss == null ? '' : 'kWh')}${srow('Pris', kr(l.per), l.per == null ? '' : 'kr/kWh')}`);
  }
  // Timmen under musen eller fingret. Ett lyft finger lämnar kvar värdet, en mus som går ut tar bort det.
  function setHover(e) {
    const s = e.target.closest && e.target.closest('#bplan .lp-svg'), r = s && s.getBoundingClientRect();
    const h = s && geom ? geom.hourAt((e.clientX - r.left) / r.width * geom.W) : null;
    if (h !== hover) { hover = h; renderPlan(); }
  }
  document.addEventListener('pointermove', e => { if (hover != null || (e.target.closest && e.target.closest('#bplan .lp-svg'))) setHover(e); });
  document.addEventListener('click', setHover);
  window.addEventListener('resize', () => render());

  // ---------- Tidsluckor ----------
  const mins = t => { const m = /^(\d\d):(\d\d)$/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
  function slots() {
    return (C.slots || []).map((s, i) => ({ i: i + 1, s, on: cur('toggle', s.enabled), start: cur('select', s.start), end: cur('select', s.end), prio: cur('select', s.priority) }));
  }
  function activeSlot() {
    const d = new Date(), now = d.getHours() * 60 + d.getMinutes();
    return slots().find(x => { const a = mins(x.start), b = mins(x.end); if (!x.on || a == null || b == null || a === b) return false; return a < b ? now >= a && now < b : now >= a || now < b; });
  }
  function timeline() {
    const segs = [];
    for (const x of slots()) {
      const a = mins(x.start), b = mins(x.end); if (a == null || b == null || a === b) continue;
      const parts = a < b ? [[a, b]] : [[a, 1440], [0, b]];
      for (const [p, q] of parts) segs.push(`<span class="${PRIO_CLS[x.prio] || ''} ${x.on ? '' : 'off'}" style="left:${p / 14.4}%;width:${(q - p) / 14.4}%" title="Lucka ${x.i}: ${esc(x.start)}–${esc(x.end)} ${esc(PRIO[x.prio] || x.prio || '')}${x.on ? '' : ' (av)'}">${x.i}</span>`);
    }
    const d = new Date(), now = (d.getHours() * 60 + d.getMinutes()) / 14.4;
    return `<div class="bt-tl"><div class="bt-tlbar">${segs.join('')}<i style="left:${now}%"></i></div>
      <div class="bt-tlax">${[0, 3, 6, 9, 12, 15, 18, 21, 24].map(h => `<span style="left:${h / 24 * 100}%">${String(h).padStart(2, '0')}</span>`).join('')}</div>
      <div class="legend"><span><i class="p-load"></i>Hus först</span><span><i class="p-batt"></i>Batteri först</span><span><i class="p-grid"></i>Nät först</span><span>Avstängda luckor är streckade. Utanför luckorna gäller Hus först.</span></div></div>`;
  }

  function renderControl() {
    const rows = slots().map(x => `<div class="bt-slot ${x.on ? 'on' : ''}">
        <span class="bt-sn">Lucka ${x.i}</span>${tgl(x.s.enabled)}
        <span class="bt-time">${timeSel(x.s.start)}<em>–</em>${timeSel(x.s.end)}</span>
        ${seg(x.s.priority, PRIO_OPTS, 'mini')}</div>`).join('');
    $('control').innerHTML = `<div class="wh"><div><div class="eyebrow">Styrning</div><h3>Hur batteriet laddas och används</h3></div>
        ${C.controls ? '<span class="chip">Ändringar skrivs till växelriktaren</span>' : '<span class="chip">Styrning avstängd i config</span>'}</div>
      <div class="bt-ctl">
        <div class="bt-grp"><div class="eyebrow">Batteri först</div>
          <div class="crow"><span>Laddeffekt</span>${stepper(C.bf_charge_rate, '%', 5)}</div>
          <div class="crow"><span>Sluta ladda vid</span>${stepper(C.bf_stop_charge, '%', 5)}</div>
          <div class="crow"><span>Ladda från nätet</span>${seg(C.bf_grid_charge, [['Disabled', 'Av'], ['Enabled', 'På']])}</div>
          <p class="so-note">Gäller i luckor med Batteri först. Med nätladdning på laddar batteriet även med köpt el, t.ex. billiga nattimmar.</p></div>
        <div class="bt-grp"><div class="eyebrow">Nät först</div>
          <div class="crow"><span>Urladdningseffekt</span>${stepper(C.gf_discharge_rate, '%', 5)}</div>
          <div class="crow"><span>Sluta ladda ur vid</span>${stepper(C.gf_stop_discharge, '%', 5)}</div>
          <div class="crow"><span>Lägsta nivå (huset)</span>${stepper(C.gf_stop_on_grid, '%', 5)}</div>
          <p class="so-note">Nät först säljer batteriets el till nätet, t.ex. under dyra timmar. Lägsta nivån gäller också när batteriet ger huset ström. Under ${nf((C.limits || {})[C.gf_stop_on_grid] ? C.limits[C.gf_stop_on_grid][0] : 10, 0)} % går inte att välja här.</p></div>
      </div>
      <div class="eyebrow" style="margin-top:16px">Tidsluckor</div>
      ${timeline()}
      <div class="bt-slots">${rows}</div>`;
  }

  // ---------- Idag och totalt ----------
  function renderToday() {
    const inn = num(C.charged_today), out = num(C.used_today), load = num(C.load_today);
    const share = out != null && load > 0 ? out / load * 100 : null;
    $('today').innerHTML = `<div class="eyebrow">Idag</div><h3>${nf(out, 1)} kWh till huset</h3>
      ${srow('Laddat', nf(inn, 1), 'kWh')}${srow('Använt (gett huset)', nf(out, 1), 'kWh')}
      ${srow('Täckte av husets förbrukning', share == null ? '–' : nf(share, 0), '%')}
      ${bar(share, 'orange')}
      ${srow('Husets förbrukning idag', nf(load, 1), 'kWh')}`;
  }
  function renderTotals() {
    const i = num(C.energy_in), o = num(C.energy_out), cap = capKwh();
    $('totals').innerHTML = `<div class="eyebrow">Mätarställning</div><h3>Växelriktarens räknare</h3>
      ${srow('Laddat totalt', nf(i, 1), 'kWh')}${srow('Använt totalt', nf(o, 1), 'kWh')}
      ${srow('Kapacitet', nf(cap, 0), 'kWh')}
      <p class="so-note">Totalräknarna kommer direkt från växelriktaren. Dagens värden ovan räknas av Home Assistant från samma räknare.</p>`;
  }
  function renderHardware() {
    const g = (title, rows) => `<div class="sgroup"><div class="eyebrow">${title}</div>${rows}</div>`;
    const s = id => esc(PRIO[(st(id) || {}).state] || (st(id) || {}).state || '–');
    $('hardware').innerHTML = `<div class="eyebrow">Växelriktare och batteri</div><h3>Growatt</h3><div class="sgroups">
      ${g('Läge', srow('Driftläge', s(C.device_mode)) + srow('Prioritet', s(C.work_mode)) + srow('Aktiv tidslucka', activeSlot() ? 'Lucka ' + activeSlot().i : 'Ingen'))}
      ${g('Batteriet', srow('Hälsa (SoH)', nf(num(C.soh), 0), '%') + srow('Kapacitet', nf(capKwh(), 0), 'kWh') + srow('Energi kvar', socNow() == null || !capKwh() ? '–' : nf(socNow() / 100 * capKwh(), 1), 'kWh') + srow('Spänning', nf(num(C.voltage), 1), 'V') + srow('Ström', nf(num(C.current), 1), 'A') + srow('Temperatur', nf(num(C.temp), 1), '°C'))}
      ${g('Växelriktaren', srow('Temperatur', nf(num(C.inverter_temp), 1), '°C') + srow('DC-buss', nf(num(C.bus_voltage), 0), 'V') + srow('Solel nu', kw(num(C.pv_power)), 'kW'))}
    </div>`;
  }

  // ---------- Historik ----------
  async function getJSON(u) { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText); return r.json(); }
  let pw = [], sc = [], dIn = [], dOut = [];
  function powerChart() {
    if (!pw.length && !sc.length) return '<div class="empty">Ingen historik ännu.</div>';
    const Wd = 760, Hh = 220, pl = 38, pr = 34, pt = 10, pb = 22, sign = C.power_sign === -1 ? -1 : 1;
    const t0 = Date.now() - 24 * 3600e3, t1 = Date.now();
    const pts = pw.filter(p => p[0] >= t0 - 3600e3).map(([t, v]) => [Math.max(t, t0), v * sign / 1000]);
    const hi = Math.max(0.5, ...pts.map(p => Math.abs(p[1]))) * 1.15;
    const x = t => pl + (t - t0) / (t1 - t0) * (Wd - pl - pr), y = v => pt + (hi - v) / (2 * hi) * (Hh - pt - pb), ys = v => pt + (100 - v) / 100 * (Hh - pt - pb);
    let g = '';
    for (const v of [-hi, -hi / 2, 0, hi / 2, hi]) g += `<line class="gl${v === 0 ? ' zero' : ''}" x1="${pl}" x2="${Wd - pr}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${pl - 5}" y="${y(v) + 3}" text-anchor="end">${nf(v, 1)}</text>`;
    for (const v of [0, 50, 100]) g += `<text class="ax" x="${Wd - pr + 5}" y="${ys(v) + 3}">${v}%</text>`;
    const first = new Date(t0); first.setMinutes(0, 0, 0);
    for (let t = first.getTime() + 3600e3; t <= t1; t += 3600e3) { const h = new Date(t).getHours(); if (h % 3) continue; g += `<text class="ax" x="${x(t)}" y="${Hh - 6}" text-anchor="middle">${String(h).padStart(2, '0')}</text>`; }
    let d = '', prev = null;
    for (const [t, v] of pts) { const yy = y(v); d += prev == null ? `M${x(t)},${yy}` : `L${x(t)},${prev}L${x(t)},${yy}`; prev = yy; }
    if (prev != null) d += `L${x(t1)},${prev}`;
    const sp = sc.filter(p => p[0] >= t0 - 3600e3).map(([t, v]) => `${x(Math.max(t, t0))},${ys(v)}`);
    const area = d ? `<path class="ar" fill="${TC('blue')}" style="opacity:.16" d="${d}L${x(t1)},${y(0)}L${x(pts[0][0])},${y(0)}Z"/><path class="ln" stroke="${TC('blue')}" d="${d}"/>` : '';
    return `<svg viewBox="0 0 ${Wd} ${Hh}" preserveAspectRatio="none" class="so-big">${g}${area}${sp.length ? `<polyline class="ln" fill="none" stroke="${TC('sage')}" stroke-dasharray="4 3" points="${sp.join(' ')}"/>` : ''}</svg>
      <div class="legend"><span><i style="background:${TC('blue')}"></i>Effekt kW (+ laddar, − ger huset)</span><span><i style="background:${TC('sage')}"></i>Laddnivå %</span></div>`;
  }
  function renderDays() {
    const el = $('days');
    if (!dIn.length && !dOut.length) { el.innerHTML = '<div class="eyebrow">Senaste 30 dagarna</div><div class="empty">Ingen historik ännu.</div>'; return; }
    const om = new Map(dOut.map(([t, v]) => [new Date(t).toDateString(), Math.max(0, v || 0)]));
    const rows = dIn.map(([t, v]) => ({ t, i: Math.max(0, v || 0), o: om.get(new Date(t).toDateString()) || 0 }));
    const Wd = 760, Hh = 220, pl = 34, pr = 8, pt = 12, pb = 22, n = rows.length, bw = (Wd - pl - pr) / n;
    const hi = Math.max(1, ...rows.flatMap(r => [r.i, r.o])) * 1.1, y = v => pt + (hi - v) / hi * (Hh - pt - pb);
    let g = '';
    for (let k = 0; k <= 4; k++) { const v = hi * k / 4; g += `<line class="gl" x1="${pl}" x2="${Wd - pr}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${pl - 5}" y="${y(v) + 3}" text-anchor="end">${nf(v, 0)}</text>`; }
    rows.forEach((r, k) => { const xx = pl + k * bw + bw * .12, w = bw * .36, dd = new Date(r.t), lab = dd.toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' });
      g += `<rect class="b-in" x="${xx}" y="${y(r.i)}" width="${w}" height="${Math.max(0, y(0) - y(r.i))}"><title>${lab}: laddat ${nf(r.i, 1)} kWh</title></rect>`;
      g += `<rect class="b-out" x="${xx + w}" y="${y(r.o)}" width="${w}" height="${Math.max(0, y(0) - y(r.o))}"><title>${lab}: använt ${nf(r.o, 1)} kWh</title></rect>`;
      if (k % 3 === 0 || k === n - 1) g += `<text class="ax" x="${xx + w}" y="${Hh - 7}" text-anchor="middle">${dd.getDate()}/${dd.getMonth() + 1}</text>`; });
    const ti = rows.reduce((a, r) => a + r.i, 0), to = rows.reduce((a, r) => a + r.o, 0);
    el.innerHTML = `<div class="wh"><div><div class="eyebrow">Senaste 30 dagarna</div><h3>${nf(to, 0)} kWh till huset</h3></div><span class="chip">laddat ${nf(ti, 0)} kWh</span></div>
      <div class="dchart flat"><svg viewBox="0 0 ${Wd} ${Hh}" preserveAspectRatio="none" class="so-big">${g}</svg>
      <div class="legend"><span><i class="l-in"></i>Laddat kWh</span><span><i class="l-out"></i>Använt kWh</span></div></div>`;
  }
  async function loadCharts() {
    const pc = $('power-chart');
    if (!pc.innerHTML) pc.innerHTML = '<div class="eyebrow">Effekt och laddnivå · 24 h</div><div class="body"><div class="empty">Hämtar …</div></div>';
    try {
      const [a, b] = await Promise.all([getJSON(`api/history?entity=${encodeURIComponent(C.power)}&hours=24`), getJSON(`api/history?entity=${encodeURIComponent(C.soc)}&hours=24`).catch(() => ({ points: [] }))]);
      pw = a.points.map(([t, v]) => [tsOf(t), v]).filter(p => Number.isFinite(p[1])); sc = b.points.map(([t, v]) => [tsOf(t), v]).filter(p => Number.isFinite(p[1]));
      pc.querySelector('.body').innerHTML = powerChart();
    } catch (e) { pc.querySelector('.body').innerHTML = `<div class="empty">Kunde inte hämta (${esc(e.message)}).</div>`; }
    try {
      const [i, o] = await Promise.all([getJSON(`api/daily?entity=${encodeURIComponent(C.energy_in)}&days=30`), getJSON(`api/daily?entity=${encodeURIComponent(C.energy_out)}&days=30`)]);
      dIn = i.points.map(([t, v]) => [tsOf(t), v]); dOut = o.points.map(([t, v]) => [tsOf(t), v]);
    } catch (e) { console.error(e); }
    try { renderDays(); } catch (e) { console.error('days', e); }
  }

  // ---------- Rendering ----------
  let queued = false;
  function render() {
    if (queued) return; queued = true;
    requestAnimationFrame(() => {
      queued = false; clearPending();
      D = BP.read(C, st);
      const live = connected && (!bad(states[C.soc]) || (sleeps() && socNow() != null));
      $('badge').className = 'badge ' + (live ? 'live' : 'stale');
      $('badge').lastElementChild.textContent = live ? 'Live · Home Assistant' : 'Väntar på data';
      const focusSel = document.activeElement && document.activeElement.tagName === 'SELECT';
      for (const f of [renderHero, renderFlow, renderPlan, renderLast, focusSel ? null : renderControl, renderToday, renderTotals, renderHardware]) { if (!f) continue; try { f(); } catch (e) { console.error(f.name, e); } }
    });
  }
  function tick() {
    const d = new Date();
    $('clock').textContent = d.toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long' }) + ' · ' + d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
  }
  setInterval(tick, 20000); tick();
  setInterval(render, 60000);

  async function start() {
    C = await getJSON('api/battery');
    if (C.title) $('title').textContent = C.title;
    if (C.subtitle) $('subtitle').textContent = C.subtitle;
    const es = new EventSource('api/stream');
    let loaded = false;
    es.addEventListener('snapshot', e => { const d = JSON.parse(e.data); states = d.states; connected = d.connected; render(); if (!loaded) { loaded = true; loadCharts(); } });
    es.addEventListener('state', e => { const s = JSON.parse(e.data); states[s.entity_id] = s; render(); });
    es.onerror = () => { connected = false; render(); };
    setInterval(loadCharts, 5 * 60 * 1000);
  }
  start().catch(e => { $('subtitle').textContent = 'Kunde inte starta: ' + e.message; });
  console.info('observatory battery view', VERSION);
})();
