// Husvyn: foto av huset med live-rutor, flödeslinjer och klickbara ytor.
// Positioner anges i procent av fotot. Layouten kan redigeras och sparas på servern.
(() => {
  'use strict';
  // Temafärg från CSS-variabel (temat sätts av theme.js)
  const TC = n => getComputedStyle(document.documentElement).getPropertyValue('--' + n).trim() || '#888';
  const VERSION = '0.78.2';
  const $ = id => document.getElementById(id);
  const stage = $('stage'), boxesEl = $('boxes'), hot = $('hot'), wires = $('wires'), handles = $('handles');
  const SVGNS = 'http://www.w3.org/2000/svg';

  // ---------- Standardlayout (procent av fotot) ----------
  const DEFAULT = {
    boxes: {
      // Översta raden: Import, Solpaneler, Huset, FTX, Varmvatten, Luftvärmepump
      nat:     { x: 1.5,  y: 3,  anchor: [36, 52] },
      sol:     { x: 18,   y: 3,  anchor: [45, 37] },
      hus:     { x: 34.5, y: 3,  anchor: [49, 50] },
      ftx:     { x: 51,   y: 3,  anchor: [33, 31.5] }, // FTX-utblåset på taket
      vv:      { x: 67.5, y: 3,  anchor: [47, 50.3] },
      vp:      { x: 84,   y: 3,  anchor: [55.2, 34.4] }, // värmepumpen sitter på baksidan
      vader:   { x: 1.5,  y: 27 },
      ladd:    { x: 84,   y: 60, anchor: [75, 50] }, // på fasaden, vänster om garagedörren
      ev6:     { x: 84,   y: 45, anchor: [87.5, 52], auto: true }, // ovanför laddboxen, strecket en bit till höger om laddboxens
      elpris:  { x: 1.5,  y: 64 },
      kostnad: { x: 54,   y: 72 },
      kamin:   { x: 45,   y: 18, anchor: [41.3, 28.6] }, // skorstenen, röken stiger härifrån
      match:   { x: 31.5, y: 73 }, // matchdag (Team Tracker), syns bara samma dag som matchen
      batt:    { x: 66.5, y: 19, anchor: [70.5, 41] }, // hembatteriet i förrådet; punkten = överkanten på batteribilden som syns genom garageväggen
    },
    hotspots: {
      solar:    { points: [[30.7, 33.2], [55, 33.6], [61.4, 40], [45.7, 44], [35.5, 40]] },
      // Hus, uterum och garage är en enda yta som öppnar planritningen
      house:    { points: [[14.5, 43.3], [25, 41.4], [29.8, 33.3], [56, 33.3], [61.8, 39.4], [72.1, 35.8], [90, 39.4], [85.4, 42.9], [85, 58.7], [78.6, 58.4], [64.3, 54.3], [64, 56.5], [47, 59], [44, 63.5], [36, 64], [35.2, 63], [19.3, 69], [15, 61.7]] },
    },
  };
  // Fönster som lyser på natten (procent)
  // Tredje värdet 'down' = takbelysning: ljuset börjar vid takkanten och lyser bara nedåt
  const GLOWS = [[47.2, 46.6, 'down'], [52.1, 45.9, 'down'], [58.3, 44.0, 'down'], [67.6, 45], [75.9, 46.3]];
  // Ljusslingan i uterummet: en liten lampa per glödlampa i fotot
  const BULBS = [[24.15, 51.97], [24.79, 52.31], [25.6, 52.31], [26.44, 51.71], [28.83, 51.41], [29.53, 50.64], [29.79, 50.3]];

  let cfg = {}, FX = {}, HPC = {}, WC = {}, CHC = {}, CARC = {}, RADC = {}, states = {}, connected = false;
  const CAR_STATE = { Idle: 'Ingen bil ansluten', Charging: 'Laddar', 'Wait for car': 'Väntar på bilen', Complete: 'Laddning klar', Error: 'Fel' };
  let layout = clone(DEFAULT), saved = clone(DEFAULT);
  let editing = false, lightMode = load('obs-light') || 'auto';

  // ---------- Hjälpare ----------
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function load(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function store(k, v) { try { localStorage.setItem(k, v); } catch {} }
  const st = id => (id && connected) ? states[id] : undefined;
  function num(id, attr) {
    const s = st(id); if (!s) return null;
    const v = parseFloat(attr ? s.attributes[attr] : s.state);
    return Number.isFinite(v) ? v : null;
  }
  const nf = (v, d = 1) => v == null ? '–' : v.toLocaleString('sv-SE', { minimumFractionDigits: d, maximumFractionDigits: d });
  const kw = w => w == null ? '–' : nf(Math.abs(w) / 1000, 2);
  // Hembatteriet: positiv effekt = laddar (power_sign -1 vänder tecknet om sensorn räknar tvärtom)
  const battSleep = () => !!(cfg.battery && window.ObsBatt && window.ObsBatt.asleep(cfg.battery, st));
  const battW = () => { const B = cfg.battery, w = B && !battSleep() ? num(B.power) : null; return w == null ? null : w * (B.power_sign === -1 ? -1 : 1); };
  const battMode = w => w == null ? null : w > 40 ? 'in' : w < -40 ? 'out' : null;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const time = iso => iso ? new Date(iso).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' }) : '–';
  function outdoorTemp() { const id = cfg.outdoor; return id && id.startsWith('weather.') ? num(id, 'temperature') : num(id); }
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => t.hidden = true, 2600); }

  const HW = { disabled: 'Av (manuell)', no_temperature: 'Temperatur saknas', switch_unavailable: 'Brytaren svarar inte', at_target: 'Måltemperatur nådd',
    idle: 'Vilar', waiting_cheap: 'Väntar på billig tid', waiting_sun: 'Väntar på sol', heating_grid: 'Värmer (billig el)', heating_solar: 'Värmer (sol)',
    heating_sun_slot: 'Värmer (soltimme)', heating_base: 'Värmer (grundtemp)', comfort_floor: 'Värmer (komfortgräns)', boost: 'Värmer nu',
    no_prices: 'Elpris saknas', no_surplus_sensor: 'Nätsensor saknas', floor_price_cap: 'Väntar (pristak)', manual: 'Manuell värmning' };
  const WX = { 'clear-night': 'Klart', sunny: 'Soligt', partlycloudy: 'Halvklart', cloudy: 'Molnigt', rainy: 'Regn', pouring: 'Skyfall', snowy: 'Snö',
    'snowy-rainy': 'Snöblandat regn', fog: 'Dimma', windy: 'Blåsigt', 'windy-variant': 'Blåsigt', lightning: 'Åska', 'lightning-rainy': 'Åskregn', hail: 'Hagel', exceptional: 'Ovanligt' };

  // ---------- Ikoner ----------
  // Linjeikoner för rutorna (färg från rubriken) och färgade väderikoner. Delas med kiosksidan via window.ObsIcons.
  const svgI = d => `<svg class="bi" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const BOX_ICON = {
    batt: svgI('<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M10 2h4M9 9h6M9 13h6M9 17h6"/>'),
    match: svgI('<circle cx="12" cy="12" r="9"/><path d="M12 7l4 3-1.5 4.5h-5L8 10zM12 3v4M16 10l4.5-1.5M14.5 14.5l2.5 4M9.5 14.5 7 18.5M8 10 3.5 8.5"/>'),
    kamin: svgI('<path d="M12 3c1 3 4 4.5 4 9a4 4 0 0 1-8 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1.5-5 0-8z"/><path d="M5 21h14"/>'),
    nat: svgI('<path d="M12 2 7 22M12 2l5 20M8.6 15h6.8M9.8 9.5h4.4M5 6h14M6 11h12"/>'),
    sol: svgI('<circle cx="12" cy="12" r="4"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/>'),
    hus: svgI('<path d="M3 11 12 4l9 7v9h-6v-6H9v6H3z"/>'),
    ftx: svgI('<path d="M3 8h9a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h7"/>'),
    vv: svgI('<path d="M12 3c3 4 6 7.5 6 11a6 6 0 0 1-12 0c0-3.5 3-7 6-11z"/><path d="M9.5 14.5a2.5 2.5 0 0 0 2.5 2.5"/>'),
    vp: svgI('<path d="M3 5h18v14H3z"/><circle cx="10" cy="12" r="3.5"/><path d="M10 8.5v7M6.5 12h7M17 9h1.5M17 12h1.5M17 15h1.5"/>'),
    ev6: svgI('<path d="M3 15v-3l2-5h11l3 5h2v3h-2M7 15H3M17 15H9M5 12h14"/><circle cx="7" cy="16" r="2"/><circle cx="17" cy="16" r="2"/>'),
    ladd: svgI('<path d="M5 3h8v18H5zM9.5 7 8 11h3l-1.5 4M13 9h2a2 2 0 0 1 2 2v5a1.5 1.5 0 0 0 3 0V8l-2-2"/>'),
    elpris: svgI('<path d="M3 17l5-6 4 3 5-7 4 4M3 21h18"/>'),
    kostnad: svgI('<path d="M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 7l12-3v3M16 13.5h2"/>'),
  };
  // Väderikoner, 32×32, med egna färger
  const CLOUD = (y = 0, fill = 'var(--c-wxcloud, color-mix(in srgb,var(--text) 78%,var(--bg)))') => `<path transform="translate(0 ${y})" d="M9 24h14.5a5 5 0 0 0 .3-10 7.5 7.5 0 0 0-14.3 1.8A4.1 4.1 0 0 0 9 24z" fill="${fill}" stroke="none"/>`;
  const SUN = (cx, cy, r) => `<g stroke="var(--gold)" stroke-width="2" stroke-linecap="round"><circle cx="${cx}" cy="${cy}" r="${r}" fill="var(--gold)"/>${[0, 45, 90, 135, 180, 225, 270, 315].map(a => { const c = Math.cos(a * Math.PI / 180), s = Math.sin(a * Math.PI / 180); return `<line x1="${(cx + c * (r + 2.5)).toFixed(1)}" y1="${(cy + s * (r + 2.5)).toFixed(1)}" x2="${(cx + c * (r + 5)).toFixed(1)}" y2="${(cy + s * (r + 5)).toFixed(1)}"/>`; }).join('')}</g>`;
  const MOON = '<path d="M20 5.5a10 10 0 1 0 6.5 15.8A8 8 0 0 1 20 5.5z" fill="var(--gold)"/>';
  const DROPS = (n = 3) => `<g stroke="var(--blue)" stroke-width="2" stroke-linecap="round">${[10, 16, 22].slice(0, n).map(x => `<line x1="${x}" y1="24" x2="${x - 1.5}" y2="28.5"/>`).join('')}</g>`;
  const FLAKES = '<g fill="var(--text)">' + [10, 16, 22].map((x, i) => `<circle cx="${x - i % 2}" cy="${26 + (i % 2) * 2}" r="1.5"/>`).join('') + '</g>';
  const BOLT = '<path d="M17 21l-3.5 5h3l-1.5 4.5 5-6h-3l1.5-3.5z" fill="var(--gold)"/>';
  const WX_SVG = {
    sunny: SUN(16, 16, 6), 'clear-night': MOON,
    partlycloudy: SUN(12, 11, 4.5) + CLOUD(3), cloudy: CLOUD(1, 'color-mix(in srgb,var(--text) 55%,var(--bg))') + CLOUD(4),
    rainy: CLOUD(-4) + DROPS(3), pouring: CLOUD(-4) + DROPS(3) + '<g stroke="var(--blue)" stroke-width="2" stroke-linecap="round"><line x1="13" y1="25" x2="11.5" y2="29.5"/><line x1="19" y1="25" x2="17.5" y2="29.5"/></g>',
    snowy: CLOUD(-4) + FLAKES, 'snowy-rainy': CLOUD(-4) + DROPS(1) + '<circle cx="16" cy="27" r="1.5" fill="var(--text)"/><circle cx="22" cy="26" r="1.5" fill="var(--text)"/>',
    hail: CLOUD(-4) + FLAKES, lightning: CLOUD(-5) + BOLT, 'lightning-rainy': CLOUD(-5) + BOLT + DROPS(1),
    fog: CLOUD(-5) + '<g stroke="var(--muted)" stroke-width="2" stroke-linecap="round"><line x1="6" y1="23" x2="26" y2="23"/><line x1="9" y1="27" x2="23" y2="27"/></g>',
    windy: '<g fill="none" stroke="var(--blue)" stroke-width="2.2" stroke-linecap="round"><path d="M4 12h15a3.5 3.5 0 1 0-3.5-3.5"/><path d="M4 18h20a3.5 3.5 0 1 1-3.5 3.5"/><path d="M4 24h9"/></g>',
    exceptional: '<path d="M16 5 28 26H4z" fill="none" stroke="var(--orange)" stroke-width="2"/><path d="M16 13v6M16 22v1" stroke="var(--orange)" stroke-width="2" stroke-linecap="round"/>',
  };
  WX_SVG['windy-variant'] = WX_SVG.windy;
  const wxIcon = (cond, cls = 'wxi') => `<svg class="${cls}" viewBox="0 0 32 32" aria-hidden="true">${WX_SVG[cond] || WX_SVG.cloudy}</svg>`;
  window.ObsIcons = { box: BOX_ICON, wx: wxIcon, label: c => WX[c] || c };
  // Aktuellt väder för kiosksidans klocka
  window.ObsHouse = { open: id => openDrawer(id), cfg: () => cfg, set: () => SET, rads: () => radList().filter(radHeating).length, media: () => mediaHtml(), mediaPlaying: () => ((cfg.media && cfg.media.players) || []).filter(p => !(SET.media_hidden || []).includes(p.entity) && (st(p.entity) || {}).state === 'playing').length, alarm: () => { const A = cfg.alarm, s = A && st(A.entity); return s ? { state: s.state, label: ALARM_L[s.state] || s.state, cls: alarmCls(s.state) } : null; }, st: id => st(id), alerts: () => { const I = cfg.info; if (!I) return 0; const on = id => (st(id) || {}).state === 'on';
      return (I.doors || []).filter(d => on(d.entity)).length + (I.leaks || []).filter(d => on(d.entity)).length + (I.smoke || []).filter(d => on(d.entity)).length; }, lightsOn: () => cfg.lights ? cfg.lights.groups.flatMap(g => g.lights).filter(l => (st(l.entity) || {}).state === 'on').length : 0, weather: () => {
    const s = st(cfg.outdoor), sun = st(cfg.sun); if (!s) return null;
    const a = s.attributes || {};
    return { cond: s.state, temp: outdoorTemp(), wind: a.wind_speed != null ? a.wind_speed / 3.6 : null, humidity: a.humidity,
      rise: sun ? time(sun.attributes.next_rising) : null, set: sun ? time(sun.attributes.next_setting) : null, rain: cfg.rain ? num(cfg.rain.today) : null };
  } };

  // ---------- Rutornas innehåll ----------
  // Inställningar från inställningssidan (gäller alla skärmar), hämtas vid start och varje minut
  let SET = { value_colors: true, solar_shimmer: true, effects: true, kiosk_people: true, menu_icons: false, weather_fx: true, box_pills: false, box_layout: 'standard', house_low_kw: 1, house_high_kw: 3, house_max_kw: 6, import_high_kw: 2, import_max_kw: 5, media_hidden: [], match_hidden: [] };
  async function loadSettings() {
    try { const r = await fetch('api/settings', { cache: 'no-store' }); if (r.ok) { SET = { ...SET, ...(await r.json()) }; applyFx(); document.body.classList.toggle('pills', !!SET.box_pills); if (!SET.box_pills) openPill = null; refresh(); } } catch {}
  }
  // Effekter (Patrik 2026-11-20, inspirerat av Sorvo): rutor och panelinnehåll tonar fram ur oskärpa,
  // glasad panel, grafer som ritas fram och ett kort sken när ett värde ändras. Av i kioskens lite-läge,
  // när systemet ber om mindre rörelse eller när det stängs av under Inställningar.
  let fxT = null, fxOpenAt = 0;
  const fxOn = () => document.body.classList.contains('fx');
  function applyFx() {
    const rm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.body.classList.toggle('fx', SET.effects !== false && !document.body.classList.contains('lite') && !rm);
  }
  function fxDrawer() {
    const dr = $('drawer'); if (!fxOn() || !dr) return;
    let i = 0;
    // Bara det som finns när panelen öppnas tonar fram. Det som ritas om eller laddas in efteråt
    // (grafer, liveuppdateringar) visas direkt, annars ser det ut som att panelen laddas om.
    fxOpenAt = performance.now();
    const els = [...$('drawer-stats').children, ...$('drawer-charts').children];
    for (const el of els) { el.style.setProperty('--i', Math.min(i++, 10)); el.classList.add('fxa'); }
    clearTimeout(fxT); fxT = setTimeout(() => els.forEach(el => el.classList.remove('fxa')), 1700);
  }
  // Färg på värdet: sol = gul när panelerna producerar, huset och nätet efter hur mycket det är
  const level = (kwv, low, high, max) => kwv == null ? '' : kwv < low ? 'c-low' : kwv < high ? '' : kwv < max ? 'c-warn' : 'c-high';
  const vcol = (id, w) => {
    if (!SET.value_colors || w == null) return '';
    if (id === 'sol') return w > 50 ? 'c-sun' : '';
    if (id === 'hus') return level(w / 1000, SET.house_low_kw, SET.house_high_kw, SET.house_max_kw);
    if (id === 'nat') return w < -30 ? 'c-low' : level(w / 1000, -Infinity, SET.import_high_kw, SET.import_max_kw);
    return '';
  };
  // Mätare i Import/Huset/Solpaneler (Patrik 2026-11-20): hur mycket effekten är i förhållande till skalan.
  const clamp01 = x => Math.max(0, Math.min(1, x));
  function gaugeSpec(id, w) {
    if (w == null) return null;
    const k = w / 1000, kwp = +cfg.solar_kwp || 14;
    if (id === 'sol') return { max: kwp, val: Math.max(0, k), ticks: [], zones: [['c-sun', 0, kwp]], cls: k > 0.05 ? 'c-sun' : '' };
    if (id === 'hus') { const max = SET.house_max_kw * 1.25; return { max, val: Math.max(0, k), ticks: [SET.house_low_kw, SET.house_high_kw, SET.house_max_kw], zones: [['c-low', 0, SET.house_low_kw], ['', SET.house_low_kw, SET.house_high_kw], ['c-warn', SET.house_high_kw, SET.house_max_kw], ['c-high', SET.house_max_kw, max]], cls: vcol('hus', w) || 'c-mid' }; }
    if (id === 'nat') { const imax = SET.import_max_kw * 1.25, emax = kwp * 0.8;
      return { bi: true, emax, imax, val: k, ticks: [SET.import_high_kw, SET.import_max_kw], zones: [['', 0, SET.import_high_kw], ['c-warn', SET.import_high_kw, SET.import_max_kw], ['c-high', SET.import_max_kw, imax]], cls: k < -0.03 ? 'c-low' : (vcol('nat', w) || 'c-mid') }; }
    return null;
  }
  function gaugeHtml(id, w) {
    const g = gaugeSpec(id, w); if (!g) return '';
    // Stapel: zonfärgad spår + fyllning + markör
    if (g.bi) {
      const fe = clamp01(-g.val / g.emax), fi = clamp01(g.val / g.imax);
      const ticks = g.ticks.map(t => `<i class="gtk" style="left:${(50 + 50 * t / g.imax).toFixed(1)}%"></i>`).join('');
      return `<div class="gbar bi ${g.cls}"><span class="gz">${g.zones.map(([c, a, b]) => `<b class="${c}" style="left:${(50 + 50 * a / g.imax).toFixed(1)}%;width:${(50 * (b - a) / g.imax).toFixed(1)}%"></b>`).join('')}<b class="c-low" style="left:0;width:50%"></b></span>` +
        (g.val < 0 ? `<span class="gf" style="left:${(50 - 50 * fe).toFixed(1)}%;width:${(50 * fe).toFixed(1)}%"></span>` : `<span class="gf" style="left:50%;width:${(50 * fi).toFixed(1)}%"></span>`) + `<i class="g0"></i>${ticks}</div>`;
    }
    const f = clamp01(g.val / g.max);
    return `<div class="gbar ${g.cls}"><span class="gz">${g.zones.map(([c, a, b]) => `<b class="${c}" style="left:${(100 * a / g.max).toFixed(1)}%;width:${(100 * (b - a) / g.max).toFixed(1)}%"></b>`).join('')}</span><span class="gf" style="left:0;width:${(100 * f).toFixed(1)}%"></span>${g.ticks.map(t => `<i class="gtk" style="left:${(100 * t / g.max).toFixed(1)}%"></i>`).join('')}</div>`;
  }
  const BOX = {
    sol: { title: 'Solpaneler', cls: 'key', drawer: 'solar', wire: 'sol', render() {
      const w = num(cfg.solar), today = num(cfg.pv_today);
      const rem = num(cfg.fc_remaining), tom = num(cfg.fc_tomorrow);
      return { v: kw(w), u: 'kW', g: gaugeHtml('sol', w), io: [['sun', today, 'Producerat', 'sun']], vc: vcol('sol', w),
        flow: w > 20 ? { cls: 'sol', dir: 'out', w } : null };
    } },
    hus: { title: 'Huset', cls: 'key', drawer: 'house', render() {
      const load = num(cfg.load), ch = num(cfg.charger);
      const house = load != null && ch != null && ch <= load ? load - ch : load;
      return { v: kw(house), u: 'kW', g: gaugeHtml('hus', house), vc: vcol('hus', house), io: [['use', num(cfg.load_today), 'Förbrukat', 'use']], flow: house > 30 ? { cls: '', dir: 'in', w: house } : null };
    } },
    vv: { title: 'Varmvatten', drawer: 'hotwater', render() {
      const t = num(cfg.hot_water, 'temperature'), s = st(cfg.hot_water);
      const heating = s && /heat|boost|comfort_floor|manual/.test(s.state);
      return { v: nf(t), u: '°C', s: s ? (HW[s.state] || s.state) : 'okänt', flow: heating ? { cls: 'warm', dir: 'in', w: 2000 } : null };
    } },
    nat: { title: 'Elnät', cls: 'key', drawer: 'grid', wire: 'grid', render() {
      const g = num(cfg.grid);
      const lbl = g == null ? 'okänt' : g > 30 ? 'Köper från nätet' : g < -30 ? 'Säljer till nätet' : 'I balans';
      return { v: kw(g), u: 'kW', g: gaugeHtml('nat', g), vc: vcol('nat', g), io: [['in', num(cfg.grid_in_today), 'Köpt', 'in'], ['out', num(cfg.grid_out_today), 'Sålt', 'out']], title: g < -30 ? 'Export' : 'Import', flow: g != null && Math.abs(g) > 30 ? { cls: 'grid', dir: g > 0 ? 'in' : 'out', w: g } : null };
    } },
    vp: { title: 'Värmepump', drawer: 'heatpump', render() {
      const w = num(cfg.heatpump), inne = num(cfg.indoor);
      // Kapseln: läge + utblås. Utfälld/vanlig ruta: inne, läge, inställd temp och utblås (Patrik 2027-01-02)
      const c = HPC.climate && st(HPC.climate), hm = c ? c.state : null, lage = hm ? (HVAC_L[hm] || hm) : null;
      const set = c && hm !== 'off' && c.attributes && c.attributes.temperature != null ? num(HPC.climate, 'temperature') : null, ut = num(HPC.exhaust);
      const ps = [lage, ut != null ? `Utblås ${nf(ut)} °C` : null].filter(Boolean).join(' · ') || `Inne ${nf(inne)} °C`;
      return { v: w == null ? '–' : Math.round(w).toLocaleString('sv-SE'), u: 'W', s: [`Inne ${nf(inne)} °C`, lage].filter(Boolean).join(' · '),
        s2: [set != null ? `Inställd ${nf(set)} °C` : null, ut != null ? `Utblås ${nf(ut)} °C` : null].filter(Boolean).join(' · '), ps, flow: w > 50 ? { cls: 'warm', dir: 'in', w } : null };
    } },
    ladd: { title: 'Laddbox', drawer: 'charger', render() {
      const w = num(cfg.charger), cs = st(CHC.car_state), kwh = num(CHC.session_kwh);
      const lbl = cs ? (CAR_STATE[cs.state] || cs.state) : (w > 50 ? 'Laddar' : 'Laddar inte');
      // Innan laddningen börjat visas planen i stället för 0,0 kWh (0.69.0)
      const d = window.ObsLadd ? window.ObsLadd.read(CHC, st) : {}, rw = window.ObsLadd && window.ObsLadd.reward(CHC, st);
      const tag = rw && rw.active ? ['Grid', `Grid Rewards: ${rw.line}`] : null; // liten markering medan ett pass pågår (0.71.0)
      if (d.unstarted && !(w > 50)) {
        const from = window.ObsLadd.starts(d);
        return { tag, v: kw(w), u: 'kW', s: d.kwh != null ? `${nf(d.kwh)} kWh planerat` : 'Ansluten', s2: from ? from : d.kwh != null ? 'Planerad nu' : 'Inte börjat', flow: null };
      }
      return { tag, v: kw(w), u: 'kW', s: rw && rw.paused && d.plugged && !(w > 50) ? 'Pausas av Tibber' : lbl, s2: kwh != null ? `Laddat ${nf(kwh)} kWh` : '',
        flow: w > 50 ? { cls: '', dir: 'in', w } : null };
    } },
    batt: { title: 'Batteri', cls: 'key', drawer: 'battery', render() {
      const B = cfg.battery; if (!B) return { hide: true, custom: '' };
      const d = window.ObsBatt ? window.ObsBatt.read(B, st) : null; // planen (0.72.0)
      const soc = num(B.soc) ?? (d ? d.pct : null), w = battW(), mode = battMode(w);
      const rest = battSleep() ? 'Viloläge' : w == null ? 'Okänd effekt' : soc != null && soc <= (B.min_soc ?? 10) + 0.5 ? 'Vilar (lägsta nivå)' : 'Vilar';
      const lbl = mode === 'in' ? `Laddar ${kw(w)} kW` : mode === 'out' ? `Ger huset ${kw(w)} kW` : rest;
      const inn = num(B.charged_today), out = num(B.used_today), nx = d ? window.ObsBatt.next(d, mode) : null;
      // Samma upplägg som Import/Solpaneler/Huset (Patrik 2027-01-01): värde, mätare, Laddat/Urladdat idag. Läget står som märke vid rubriken.
      const plan = nx ? (nx.event || nx.row || '') : '';
      const tagTxt = mode === 'in' ? `Laddar ${kw(w)} kW` : mode === 'out' ? `Ger ${kw(w)} kW` : rest.replace(/ \(.*/, '');
      const minS = B.min_soc ?? 10, pct = soc == null ? null : Math.max(0, Math.min(100, soc));
      const g = pct == null ? '' : `<div class="gbar ${mode === 'in' ? 'c-low' : 'c-mid'}"><span class="gz"><b class="c-high" style="left:0;width:${minS}%"></b><b class="c-low" style="left:${minS}%;width:${100 - minS}%"></b></span><span class="gf" style="left:0;width:${pct.toFixed(1)}%"></span><i class="gtk" style="left:${minS}%"></i></div>`;
      return { v: soc == null ? '–' : Math.round(soc), u: '%', g, io: [['in', inn, 'Laddat', 'in'], ['out', out, 'Urladdat', 'out']],
        tag: [tagTxt, [lbl, plan].filter(Boolean).join(' · ')], ps: plan ? `${lbl} · ${plan}` : lbl,
        flow: mode ? { cls: mode === 'in' ? 'sol' : 'grid', dir: mode, w } : null };
    } },
    ev6: { title: 'EV6', drawer: 'car', render() {
      const soc = num(CARC.soc_kia || CARC.soc || cfg.ev_soc), range = num(CARC.range), chg = st(CARC.charging), plug = st(CARC.plug);
      // Laddboxen vet oftast före Kia-molnet om bilen laddar eller är ansluten
      const cs = st(CHC.car_state) ? st(CHC.car_state).state : null;
      const charging = (chg && chg.state === 'on') || cs === 'Charging';
      const plugged = (plug && plug.state === 'on') || (cs && cs !== 'Idle'), lim = num(CARC.ac_limit);
      return { v: soc == null ? '–' : Math.round(soc), u: '%', s: `${range == null ? '–' : Math.round(range)} km räckvidd`, s2: (charging ? 'Laddar' : plugged ? 'Ansluten' : 'Inte ansluten') + (lim != null ? ` · gräns ${Math.round(lim)} %` : ''), soc, mark: lim, socLabel: false,
        flow: charging ? { cls: '', dir: 'in', w: num(cfg.charger) || 3000 } : null };
    } },
    vader: { title: 'Ute / nu', cls: 'weather', drawer: 'weather', render() {
      const s = st(cfg.outdoor), sun = st(cfg.sun);
      const a = s ? s.attributes : {};
      return { pill: { v: nf(outdoorTemp()), u: '°C', s: 'Ute · ' + (s ? (WX[s.state] || s.state) : 'okänt') }, custom: `<div class="k">Ute / nu</div>
        <div class="v">${nf(outdoorTemp())}<small>°C</small></div>
        <div class="s">${s ? (WX[s.state] || s.state) : 'okänt'}</div>
        <div class="row"><span>Vind<b>${a.wind_speed != null ? nf(a.wind_speed / 3.6) : '–'} <small>m/s</small></b></span>
          <span>Fukt<b>${a.humidity != null ? Math.round(a.humidity) : '–'} %</b></span>
          <span>↑ Sol upp<b>${sun ? time(sun.attributes.next_rising) : '–'}</b></span>
          <span>↓ Sol ned<b>${sun ? time(sun.attributes.next_setting) : '–'}</b></span></div>` };
    } },
    elpris: { title: 'Elpris idag', cls: 'wide price-box', drawer: 'price', render() {
      const p = num(cfg.price), s = st(cfg.price), a = s ? s.attributes : {};
      const list = v => Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : [];
      const arr = list(a.today), tom = a.tomorrow_valid === false ? [] : list(a.tomorrow);
      const mean = xs => xs.length ? xs.reduce((x, y) => x + y, 0) / xs.length : null;
      const avg = Number.isFinite(+a.average) && +a.average > 0 ? +a.average : mean(arr);
      const spot = num(cfg.spot), pct = p != null && avg ? Math.round((p / avg - 1) * 100) : null;
      const sign = v => (v > 0 ? '+' : v < 0 ? '−' : '±') + Math.abs(v);
      // Sol idag mot prognos och imorgon (Solcast)
      const sol = num(cfg.pv_today), prog = num(cfg.solcast_today), solTom = num(cfg.solcast_tomorrow);
      const bar = prog > 0 && sol != null ? Math.min(100, sol / prog * 100) : 0;
      return { pill: { v: nf(p, 2), u: 'kr/kWh', s: 'Elpris' + (pct != null ? ` · ${sign(pct)} % mot snitt` : '') }, custom: `<div class="k">Idag / elpris</div>
        <div class="ptop"><div class="v">${nf(p, 2)}<small>kr/kWh nu</small></div>
          <div class="pnow">${spot != null ? `<span class="spot">Spotpris ${nf(spot, 2)} kr</span>` : ''}${pct != null ? `<span class="${pct > 0 ? 'up' : 'down'}">${sign(pct)} % mot snitt</span>` : ''}</div></div>
        ${priceSpark(arr, tom)}
        <div class="psol"><div><div class="psl">Sol idag <b>${nf(sol)}</b> / ${nf(prog)} kWh</div><div class="pbar"><span style="width:${bar}%"></span></div></div>
          <div class="pst">Imorgon <b>${nf(solTom)}</b> kWh</div></div>` };
    } },
    ftx: { title: 'FTX', drawer: 'ftx', render() {
      if (!FX.supply) return { custom: '<div class="k">FTX</div><div class="s">Ingen FTX i config</div>' };
      const unitOn = st(FX.unit) ? st(FX.unit).state === 'on' : null, boost = st(FX.boost) && st(FX.boost).state === 'on', away = st(FX.away) && st(FX.away).state === 'on';
      const lbl = unitOn === false ? 'avstängd' : boost ? 'forcering' : away ? 'bortaläge' : `nivå ${num(FX.fan_level) == null ? '–' : Math.round(num(FX.fan_level))}`;
      return { pill: { v: nf(num(FX.supply)), u: '°C', s: 'FTX · ' + lbl }, custom: `<div class="k">FTX</div><div class="v">${nf(num(FX.supply))}<small>°C tilluft</small></div>
        <div class="s">Återvinner ${nf(num(FX.efficiency), 0)} % · ${esc(lbl)}</div>`,
        flow: unitOn ? { cls: 'air', dir: 'in', w: 1200 } : null };
    } },
    kamin: { title: 'Kamin', drawer: 'kamin', render() {
      const K = cfg.stove; if (!K) return { hide: true, v: '', u: '' };
      const t = num(K.temp), thr = K.burn || 40;
      if (t != null) { if (t >= thr) stoveBurning = true; else if (t < thr - 2) stoveBurning = false; }
      const warm = !stoveBurning && t != null && t >= thr - 12;
      const on = (K.fans || []).filter(f => { const s = st(f.entity); return s && s.state === 'on'; }).map(f => f.name);
      return { hide: !stoveBurning && !warm, v: nf(t, 0), u: '°C', s: stoveBurning ? 'Eldar' + (t >= (K.full || 75) ? ' för fullt' : '') : 'Avsvalnar',
        s2: on.length > 1 ? on.length + ' fläktar på' : on.length ? on[0] + ' på' : 'Fläktar av', flow: stoveBurning ? { cls: 'warm', dir: 'out', w: 1500 } : null };
    } },
    kostnad: { title: 'Idag / pengar', cls: 'wide money-box', drawer: 'money', render() { return { pill: { v: kr(num(cfg.cost_today)), u: 'kr', s: 'Kostnad idag' }, custom: moneyPage() }; } },
    match: { title: 'Match', cls: 'wide match-box', render() { const h = matchHtml(); return h ? { custom: h } : { hide: true, custom: editing ? '<div class="k">Match</div><div class="s">Syns bara på matchdagar</div>' : '' }; } },
  };

  // ---------- Matchdag (Team Tracker), Patrik 2026-11-20 ----------
  // Rutan syns samma dag som matchen (eller medan den pågår). Krysset döljer just den matchen (sparas i inställningarna).
  function todaysMatch() {
    const S = cfg.sports; if (!S || !Array.isArray(S.sensors)) return null;
    const today = new Date().toDateString(), hidden = SET.match_hidden || [];
    const list = S.sensors.map(sc => ({ sc, s: st(sc.entity) })).filter(x => x.s && x.s.attributes && x.s.attributes.date).map(x => ({ ...x, a: x.s.attributes, t: new Date(x.s.attributes.date) }))
      .filter(x => !isNaN(x.t) && (x.t.toDateString() === today || x.a.state === 'IN') && !hidden.includes(String(x.a.event_id)));
    list.sort((x, y) => (y.a.state === 'IN') - (x.a.state === 'IN') || x.t - y.t);
    return list[0] || null;
  }
  function matchHtml() {
    const m = todaysMatch(); if (!m) return '';
    const { sc, a, t } = m, stt = String(a.state || '').toUpperCase();
    const home = a.team_homeaway !== 'away';
    const img = k => `<img src="api/sport_img?e=${encodeURIComponent(sc.entity)}&k=${k}" alt="">`;
    const team = (k, name, rec, win) => `<div class="mteam${win ? ' win' : ''}">${img(k)}<b>${esc(name || '')}</b>${rec ? `<small>${esc(rec)}</small>` : ''}</div>`;
    const us = team('team', a.team_name, a.team_record, stt === 'POST' && a.team_winner), them = team('opponent', a.opponent_name, a.opponent_record, stt === 'POST' && a.opponent_winner);
    const hs = home ? a.team_score : a.opponent_score, as = home ? a.opponent_score : a.team_score;
    const mid = stt === 'IN' ? `<b class="msc live">${esc(hs ?? 0)} – ${esc(as ?? 0)}</b><small class="mlive">● ${esc(a.clock || 'pågår')}</small>`
      : stt === 'POST' ? `<b class="msc">${esc(hs ?? 0)} – ${esc(as ?? 0)}</b><small>Slut</small>`
      : `<b class="msc">${t.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })}</b><small>${esc(a.kickoff_in || 'idag')}</small>`;
    const foot = stt === 'IN' && a.last_play ? String(a.last_play) : [a.venue, a.tv_network ? 'TV ' + String(a.tv_network).split('/')[0] : ''].filter(Boolean).join(' · ');
    return `<div class="k">${esc(sc.label || a.league_name || a.league || 'Match')} · ${stt === 'IN' ? 'pågår' : stt === 'POST' ? 'slutresultat' : 'idag'}<button class="mx" type="button" data-match-hide="${esc(String(a.event_id || ''))}" title="Dölj den här matchen" aria-label="Dölj den här matchen">×</button></div>
      <div class="mrow">${home ? us + `<div class="mmid">${mid}</div>` + them : them + `<div class="mmid">${mid}</div>` + us}</div>
      ${foot ? `<div class="s">${esc(foot)}</div>` : ''}`;
  }
  document.addEventListener('click', async e => {
    const b = e.target.closest && e.target.closest('[data-match-hide]'); if (!b || editing) return;
    e.stopPropagation(); e.preventDefault();
    const id = b.dataset.matchHide; if (!/^[0-9]{1,15}$/.test(id)) return;
    SET.match_hidden = [...(SET.match_hidden || []).filter(x => x !== id), id].slice(-30); renderBoxes();
    try { await fetch('api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ match_hidden: SET.match_hidden }) }); } catch {}
  }, true);

  // ---------- Kaminen: samma uträkning som kamin-kortet ----------
  // Eldar = utblåset når burn (slutar 2 °C under, så att det inte fladdrar). Värmen är en GROV uppskattning:
  // heat_kw vid full_temp, linjärt efter hur mycket varmare utblåset är än rummet, högst max_kw.
  const KHYST = 2;
  let KAM = { pts: null, at: 0, loading: false, fanKwh: {} };
  async function loadKamin(force) {
    const K = cfg.stove; if (!K || !K.temp || KAM.loading || (!force && Date.now() - KAM.at < 120000)) return;
    KAM.loading = true;
    try {
      const r = await fetch(`api/history?entity=${encodeURIComponent(K.temp)}&hours=36`, { cache: 'no-store' });
      if (r.ok) KAM.pts = ((await r.json()).points || []).map(([t, v]) => ({ t: typeof t === 'string' ? Date.parse(t) : +t, v: +v })).filter(p => Number.isFinite(p.t) && Number.isFinite(p.v)).sort((a, b) => a.t - b.t);
      for (const f of K.fans || []) if (f.energy) {
        const d = await fetch(`api/daily?entity=${encodeURIComponent(f.energy)}&days=1`, { cache: 'no-store' }).then(x => x.ok ? x.json() : null).catch(() => null);
        const p = d && d.points && d.points[d.points.length - 1]; if (p) KAM.fanKwh[f.energy] = p[1];
      }
    } catch {}
    KAM.loading = false; KAM.at = Date.now();
    if (drawerOpen === 'kamin') renderDrawerStats();
  }
  function kaminAnalyze() {
    const K = cfg.stove || {}, thr = K.burn || 40, now = Date.now();
    const pts = (KAM.pts || []).slice(), cur0 = num(K.temp);
    if (cur0 != null) pts.push({ t: now, v: cur0 });
    const cold = pts.map(p => p.v).filter(v => v < thr - KHYST).sort((a, b) => a - b);
    const base = Math.min(cold.length ? cold[Math.floor(cold.length / 2)] : 22, thr - 5);
    const heatKw = v => Math.min((K.heat_kw || 6) * Math.max(0, (v - base) / Math.max(5, (K.full_temp || 90) - base)), K.max_kw || Infinity);
    const mid = new Date(); mid.setHours(0, 0, 0, 0); const m0 = mid.getTime(), gap = 10 * 60000;
    const fires = []; let cur = null, todaySec = 0, todayKwh = 0, todayMax = null, todayMaxAt = null;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], next = pts[i + 1], nextT = next ? next.t : now;
      const on = cur ? p.v >= thr - KHYST : p.v >= thr;
      const bridge = on && next && next.t - p.t > gap && next.v >= thr - KHYST;
      const end = bridge ? nextT : Math.min(nextT, p.t + gap), vSeg = bridge ? (p.v + next.v) / 2 : p.v;
      if (p.t >= m0 && (todayMax === null || p.v > todayMax)) { todayMax = p.v; todayMaxAt = p.t; }
      if (on && !cur) cur = { start: p.t, end: null, kwh: 0, max: p.v };
      if (!on && cur) { cur.end = p.t; fires.push(cur); cur = null; }
      if (cur) {
        const kw = heatKw(vSeg); cur.kwh += kw * (end - p.t) / 3600000; cur.max = Math.max(cur.max, p.v);
        const a = Math.max(p.t, m0); if (end > a) { todaySec += (end - a) / 1000; todayKwh += kw * (end - a) / 3600000; }
        if (end < nextT) { cur.end = end; fires.push(cur); cur = null; }
      }
    }
    if (cur) fires.push(cur);
    const live = fires.length && fires[fires.length - 1].end === null ? fires[fires.length - 1] : null;
    const recent = pts.filter(p => p.t >= now - 1200000).map(p => p.v);
    const cooling = cur0 != null && recent.length ? Math.max(...recent) - cur0 > 3 : false;
    return { fires, live, base, todaySec, todayKwh, todayMax, todayMaxAt, cooling, kwNow: cur0 != null && live ? heatKw(cur0) : 0, today: fires.filter(f => (f.end ?? now) > m0) };
  }
  const durTxt = sec => { const m = Math.round(sec / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`; };
  const hm = t => new Date(t).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
  const dayLbl = t => { const d = new Date(t), m = new Date(); m.setHours(0, 0, 0, 0); return d >= m ? 'idag' : d >= m - 86400000 ? 'igår' : d.toLocaleDateString('sv-SE', { weekday: 'short' }); };
  // Energi per period (idag, igår, vecka, månad, år) från HA:s långtidsstatistik
  const ENR = {};
  async function loadEnergy(id) {
    const E = ENR[id] || (ENR[id] = { at: 0, loading: false, d: null, m: null });
    if (E.loading || Date.now() - E.at < 300000) return;
    E.loading = true;
    try {
      const get = u => fetch(u, { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null);
      const [d, m] = await Promise.all([get(`api/daily?entity=${encodeURIComponent(id)}&days=40`), get(`api/monthly?entity=${encodeURIComponent(id)}&months=13`)]);
      const pts = x => ((x && x.points) || []).map(([t, v]) => ({ t: typeof t === 'string' ? Date.parse(t) : +t, v: +v })).filter(p => Number.isFinite(p.t) && Number.isFinite(p.v));
      E.d = pts(d); E.m = pts(m);
      // mätarställningen vid midnatt, så att Idag räknas live i stället för från timstatistiken
      const mid = new Date(); mid.setHours(0, 0, 0, 0);
      const h = Math.ceil((Date.now() - mid.getTime()) / 3600000) + 1;
      const hp = pts(await get(`api/history?entity=${encodeURIComponent(id)}&hours=${h}`)).sort((a, b) => a.t - b.t);
      const before = hp.filter(p => p.t <= mid.getTime() + 60000);
      E.base = before.length ? before[before.length - 1].v : hp.length ? hp[0].v : null;
    } catch {}
    E.loading = false; E.at = Date.now();
    if (drawerOpen) renderDrawerStats();
  }
  function energySection(id, title) {
    if (!id) return '';
    loadEnergy(id);
    const E = ENR[id] || {};
    if (!E.d) return `<section class="sx"><div class="sh">${esc(title || 'Energi')}</div><div class="empty">Hämtar statistik …</div></section>`;
    const now = new Date(), day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const wk0 = day0 - ((now.getDay() + 6) % 7) * 86400000, mon0 = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const pmon0 = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime(), yr0 = new Date(now.getFullYear(), 0, 1).getTime();
    const sum = (arr, a, b) => { const x = arr.filter(p => p.t >= a && p.t < b); return x.length ? x.reduce((s, p) => s + p.v, 0) : null; };
    const inf = Infinity, cur = num(id), cap = Math.max(30, 3 * Math.max(0, ...E.d.map(p => p.v))), live = cur != null && E.base != null && cur >= E.base && cur - E.base <= cap ? cur - E.base : null;
    const today = live ?? sum(E.d, day0, inf), yday = sum(E.d, day0 - 86400000, day0);
    const week = live != null ? (sum(E.d, wk0, day0) || 0) + live : sum(E.d, wk0, inf);
    const month = sum(E.m, mon0, inf) ?? sum(E.d, mon0, inf), pmonth = sum(E.m, pmon0, mon0), year = sum(E.m, yr0, inf);
    const lyMonth = sum(E.m, new Date(now.getFullYear() - 1, now.getMonth(), 1).getTime(), new Date(now.getFullYear() - 1, now.getMonth() + 1, 1).getTime());
    const f = v => v == null ? '–' : nf(v, v < 10 ? 1 : 0);
    const stat = (k, v, sub) => `<div class="dstat"><span>${esc(k)}</span><b>${f(v)}<small>kWh</small></b>${sub ? `<em>${esc(sub)}</em>` : ''}</div>`;
    // staplar för de senaste 14 dagarna
    const days = []; for (let i = 13; i >= 0; i--) { const a = day0 - i * 86400000; days.push({ a, v: i ? sum(E.d, a, a + 86400000) : today }); }
    const mx = Math.max(0.1, ...days.map(x => x.v || 0));
    const bars = days.map(x => `<div class="ebar${x.a === day0 ? ' now' : ''}" title="${new Date(x.a).toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' })}: ${f(x.v)} kWh"><i style="height:${Math.round((x.v || 0) / mx * 100)}%"></i><span>${'SMTOTFL'[new Date(x.a).getDay()]}</span></div>`).join('');
    const avg = days.slice(0, 13).filter(x => x.v != null), avgV = avg.length ? avg.reduce((s, x) => s + x.v, 0) / avg.length : null;
    return `<section class="sx"><div class="sh">${esc(title || 'Energi')}</div><div class="dstats k3">
        ${stat('Idag', today, '')}${stat('Igår', yday, '')}${stat('Denna vecka', week, '')}
        ${stat(now.toLocaleDateString('sv-SE', { month: 'long' }).replace(/^./, c => c.toUpperCase()), month, lyMonth != null ? `Förra året ${f(lyMonth)} kWh` : '')}${stat('Förra månaden', pmonth, '')}${stat('I år', year, '')}</div>
        <div class="ebars">${bars}</div><div class="enote">Senaste 14 dagarna${avgV != null ? ` · snitt ${f(avgV)} kWh/dag` : ''}</div></section>`;
  }
  // Enheter som dragit mest el idag (energipanelens enhetslista i HA), kWh och kostnad
  let devToday = null, devErr = '';
  async function loadDevToday() {
    try { const r = await fetch('api/devices_today', { cache: 'no-store' }); if (!r.ok) throw new Error('HTTP ' + r.status); devToday = await r.json(); devErr = ''; }
    catch (e) { devErr = e.message; }
    if (drawerOpen === 'money') renderDrawerStats();
  }
  setInterval(() => { if (drawerOpen === 'money') loadDevToday(); }, 3 * 60 * 1000);
  function devTodayHtml() {
    const head = '<div class="eyebrow">Mest el idag</div>';
    if (!devToday) return head + `<p class="dnote">${devErr ? 'Kunde inte hämta (' + esc(devErr) + ').' : 'Hämtar …'}</p>`;
    const all = devToday.devices.filter(d => d.kwh >= 0.005), top = all.slice(0, 12);
    if (!top.length) return head + '<p class="dnote">Inga mätta enheter har dragit el idag ännu.</p>';
    const mx = Math.max(top[0].kwh, 0.001), sumK = all.reduce((a, d) => a + d.kwh, 0), sumR = all.reduce((a, d) => a + d.kr, 0);
    const load = num(cfg.load_today);
    const row = (n, k, r, cls) => `<div class="drow${cls ? ' ' + cls : ''}"><span>${esc(n)}</span><b>${nf(k, k < 10 ? 2 : 1)} <small>kWh</small></b><b class="money">${nf(r, r < 10 ? 2 : 1)} <small>kr</small></b><i><em style="width:${Math.max(1, Math.round(k / mx * 100))}%"></em></i></div>`;
    return head + `<div class="dlist"><div class="drow dh"><span>Enhet</span><b>Energi</b><b>Kostnad</b><i></i></div>${top.map(d => row(d.name, d.kwh, d.kr)).join('')}
      ${all.length > top.length ? row(`${all.length - top.length} till`, all.slice(12).reduce((a, d) => a + d.kwh, 0), all.slice(12).reduce((a, d) => a + d.kr, 0), 'rest') : ''}
      <div class="drow sum"><span>Summa mätta enheter</span><b>${nf(sumK, 1)} <small>kWh</small></b><b class="money">${nf(sumR, 1)} <small>kr</small></b><i></i></div></div>
      <p class="dnote">Från enheterna i Home Assistants energipanel sedan midnatt.${load != null ? ` Huset har förbrukat ${nf(load, 1)} kWh${load - sumK > 0.1 ? `, ${nf(load - sumK, 1)} kWh av det är inte mätt per enhet` : ''}.` : ''} Kostnaden är elpriset med avgifter varje femminutersperiod gånger förbrukningen, så solel räknas som köpt.</p>`;
  }
  // Största förbrukarna just nu, från de effektsensorer som står i config.house.consumers
  function consumersCtl() {
    const C = cfg.consumers; if (!C || !C.length) return '';
    const load = num(cfg.load);
    const rows = C.map(c => ({ ...c, w: num(c.entity) })).filter(c => c.w != null && c.w >= 5).sort((a, b) => b.w - a.w);
    const known = rows.reduce((s, c) => s + c.w, 0), total = Math.max(load || 0, known), top = rows.slice(0, 10), mx = Math.max(total, 1);
    const w = v => v >= 1000 ? `${nf(v / 1000, 2)} kW` : `${Math.round(v)} W`;
    const row = (n, v, cls) => `<div class="crow${cls ? ' ' + cls : ''}"><span>${esc(n)}</span><b>${w(v)}</b><i><em style="width:${Math.max(1, Math.round(v / mx * 100))}%"></em></i>${total > 0 ? `<small>${Math.round(v / total * 100)} %</small>` : '<small></small>'}</div>`;
    const rest = load != null ? load - known : null;
    return `<div class="eyebrow">Största förbrukarna just nu</div>${top.length ? `<div class="clist">${top.map(c => row(c.name, c.w)).join('')}${rest != null && rest > 20 ? row('Övrigt (ej mätt)', rest, 'rest') : ''}</div>` : '<p class="dnote">Inget drar mer än 5 W just nu.</p>'}
      <p class="dnote">Andel av husets förbrukning ${total > 0 ? w(total) : '–'}. ${rows.length > top.length ? `${rows.length - top.length} till drar mindre. ` : ''}Lampor och kameror är beräknade värden.</p>`;
  }
  // Kaminens fläktar med styrning, som kaminkortet i HA: tryck = på/av, hastighet för takfläkten, fläktläge för luftvärmepumpen, fläktpaus
  const FAN_ICON = {
    ceiling: '<svg viewBox="0 0 24 24"><circle cx="12" cy="9" r="1.6"/><path d="M12 3v4.4M12 10.6v1.4M4 9h6.4M13.6 9H20M5 13.5c2-1.2 4.4-1.6 7-1.6s5 .4 7 1.6"/></svg>',
    fan: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="1.8"/><path d="M12 10.2C10 6 11 3 14 3.6c2.4.5 1.6 4.4-2 6.6M13.8 12c4.2-2 7.2-1 6.6 2-.5 2.4-4.4 1.6-6.6-2M12 13.8c2 4.2 1 7.2-2 6.6-2.4-.5-1.6-4.4 2-6.6M10.2 12C6 14 3 13 3.6 10c.5-2.4 4.4-1.6 6.6 2"/></svg>',
    hvac: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="9" rx="1.5"/><path d="M7 17c0 1.5 1 2.5 1 4M12 17c0 1.5 1 2.5 1 4M17 17c0 1.5 1 2.5 1 4M6 10h12"/></svg>' };
  const FMODE = { auto: 'Auto', quiet: 'Tyst' };
  function stoveFanState(f) {
    const s = st(f.entity); if (!s) return { cls: 'na', text: 'Saknas', on: false };
    const na = s.state === 'unavailable' || s.state === 'unknown';
    if (f.entity.startsWith('climate.')) {
      const on = s.state === (f.hvac_mode || 'fan_only'), a = s.attributes || {};
      const mode = { off: 'Av', heat: 'Värme', cool: 'Kyla', fan_only: 'Fläkt', dry: 'Torka', heat_cool: 'Auto' }[s.state] || s.state;
      return { cls: na ? 'na' : on ? 'on' : '', on, text: na ? 'Ej nåbar' : on && a.fan_mode ? `${mode} · ${FMODE[a.fan_mode] || a.fan_mode}` : mode };
    }
    const on = s.state === 'on', pct = on && f.entity.startsWith('fan.') && s.attributes && Number.isFinite(s.attributes.percentage) ? Math.round(s.attributes.percentage) + ' %' : '';
    const w = f.power ? num(f.power) : null;
    return { cls: na ? 'na' : on ? 'on' : '', on, text: na ? 'Ej nåbar' : [pct || (on ? 'På' : 'Av'), w != null && (on || w >= 1) ? Math.round(w) + ' W' : ''].filter(Boolean).join(' · ') };
  }
  function stoveCtl() {
    const K = cfg.stove; if (!K || !(K.fans || []).length) return '';
    const ctl = !!K.controls, ps = K.pause_script ? st(K.pause_script) : null;
    const tiles = K.fans.map(f => {
      const x = stoveFanState(f), e = f.energy != null ? KAM.fanKwh[f.energy] : undefined;
      return `<button class="kftile ${x.cls}" ${ctl ? `data-kf="toggle" data-kfe="${esc(f.entity)}" data-on="${x.on}"` : ''} ${x.cls === 'na' || !ctl ? 'disabled' : ''}>
        <span class="kfi">${FAN_ICON[f.icon] || FAN_ICON.fan}</span><span class="kfn">${esc(f.name)}</span><small>${esc(x.text)}</small>${e != null ? `<em>${nf(e, e < 1 ? 2 : 1)} kWh idag</em>` : ''}</button>`;
    }).join('');
    // hastigheter / fläktlägen för de fläktar som är på
    const extra = !ctl ? '' : K.fans.map(f => {
      const s = st(f.entity), x = stoveFanState(f); if (!s || !x.on) return '';
      if (f.entity.startsWith('fan.')) {
        const step = Number(s.attributes.percentage_step) || 0; if (!step || step > 50) return '';
        const n = Math.round(100 / step), cur = Number(s.attributes.percentage);
        const b = []; for (let i = 1; i <= n; i++) { const p = Math.round(i * step); b.push(`<button class="${Math.abs(cur - p) < step / 2 ? 'sel' : ''}" data-kf="speed" data-kfe="${esc(f.entity)}" data-v="${p}">${i}</button>`); }
        return `<div class="kfrow"><span>${esc(f.name)}</span><div class="kfseg">${b.join('')}</div></div>`;
      }
      if (f.entity.startsWith('climate.')) {
        const modes = s.attributes.fan_modes || []; if (!modes.length) return '';
        return `<div class="kfrow"><span>${esc(f.name)}</span><div class="kfseg">${modes.map(m => `<button class="${s.attributes.fan_mode === m ? 'sel' : ''}" data-kf="fanmode" data-kfe="${esc(f.entity)}" data-v="${esc(m)}">${esc(FMODE[m] || m)}</button>`).join('')}</div></div>`;
      }
      return '';
    }).join('');
    let pause = '';
    if (ctl && ps) {
      if (ps.state === 'on') {
        const end = Date.parse(ps.attributes.last_triggered || ps.last_updated) + (K.pause_minutes || 45) * 60000, left = Math.max(1, Math.ceil((end - Date.now()) / 60000));
        pause = `<button class="kfpause on" data-kf="resume">Fläktarna pausade${Number.isFinite(left) ? ` · ${left} min kvar` : ''} · <b>Starta igen</b></button>`;
      } else if (K.fans.some(f => stoveFanState(f).on)) pause = `<button class="kfpause" data-kf="pause">Pausa fläktarna ${K.pause_minutes || 45} min</button>`;
    }
    return `<div class="eyebrow">Fläktar</div><div class="kftiles">${tiles}</div>${extra}${pause}`;
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-kf]'); if (!b || !b.closest('#dctl')) return;
    e.stopPropagation();
    const op = b.dataset.kf, ent = b.dataset.kfe, v = b.dataset.v;
    const body = op === 'toggle' ? { op, entity: ent, on: b.dataset.on !== 'true' } : op === 'speed' ? { op, entity: ent, pct: Number(v) } : op === 'fanmode' ? { op, entity: ent, mode: v } : { op };
    if (op === 'toggle') { const s = states[ent], f = (cfg.stove.fans || []).find(x => x.entity === ent);
      if (s && f && !ent.startsWith('climate.')) { states[ent] = Object.assign({}, s, { state: body.on ? 'on' : 'off' }); renderDrawerStats(); } }
    sendCtl({ action: 'stove', value: body }, true);
  }, true);

  function kaminRich() {
    const K = cfg.stove || {}; loadKamin();
    const t = num(K.temp), room = K.room ? num(K.room) : null, loaded = !!KAM.pts, a = kaminAnalyze();
    const stat = (k, v, u, sub) => `<div class="dstat"><span>${esc(k)}</span><b>${v}<small>${esc(u || '')}</small></b>${sub ? `<em>${esc(sub)}</em>` : ''}</div>`;
    const status = a.live ? (a.cooling ? 'Brinner ner' : 'Eldar') : t != null && t >= (K.burn || 40) - 12 ? 'Avsvalnar' : 'Kall';
    const wood = a.todayKwh >= 0.5 ? `≈ ${nf(a.todayKwh / (4.2 * (K.efficiency || 0.8)), 1)} kg ved` : '';
    const fires = a.fires.slice(-6).reverse();
    return `<section class="sx hero kam"><div><div class="sk">${esc(status)}</div><div class="sbig">${nf(t, 0)}<small>°C</small></div>
        <div class="ss">${a.live ? `Sedan ${hm(a.live.start)} · ${durTxt((Date.now() - a.live.start) / 1000)}` : a.fires.length ? `Senast eldat ${dayLbl(a.fires[a.fires.length - 1].start)} ${hm(a.fires[a.fires.length - 1].start)}` : 'Inte eldat det senaste dygnet'}</div></div>
        <div class="hr"><div class="sk">Värme nu</div><div class="smid">${a.live ? '≈ ' + nf(a.kwNow, 1) : '0'}<small>kW</small></div>
        <div class="ss">${room != null ? `${esc(K.room_name || 'Rummet')} ${nf(room)} °C` : ''}</div></div></section>
      <section class="sx"><div class="sh">Idag</div><div class="dstats k3">
        ${stat('Eldat', loaded ? (a.todaySec >= 60 ? (a.todaySec < 3600 ? Math.round(a.todaySec / 60) : `${Math.floor(a.todaySec / 3600)}:${String(Math.round(a.todaySec % 3600 / 60)).padStart(2, '0')}`) : '–') : '…', a.todaySec >= 3600 ? 'h' : a.todaySec >= 60 ? 'min' : '', a.today.length ? `${a.today.length} ${a.today.length === 1 ? 'eldning' : 'eldningar'}` : 'Inte eldat idag')}
        ${stat('Värme', loaded ? '≈ ' + nf(a.todayKwh, a.todayKwh < 10 ? 1 : 0) : '…', 'kWh', wood)}
        ${stat('Högst', a.todayMax != null ? nf(a.todayMax, 0) : '–', '°C', a.todayMaxAt ? 'kl ' + hm(a.todayMaxAt) : '')}</div></section>
      <section class="sx"><div class="sh">Eldningar senaste 36 h</div>${!loaded ? '<div class="empty">Hämtar historik …</div>' : fires.length ? `<div class="kfires">${fires.map(f => `<div class="kfire${f.end === null ? ' live' : ''}"><span>${dayLbl(f.start)} ${hm(f.start)}–${f.end === null ? 'nu' : hm(f.end)}</span><span>${durTxt(((f.end ?? Date.now()) - f.start) / 1000)}</span><span>≈ ${nf(f.kwh, f.kwh < 10 ? 1 : 0)} kWh</span><span>max ${nf(f.max, 0)}°</span></div>`).join('')}</div>` : '<div class="dnote">Inga eldningar.</div>'}</section>
      <p class="dnote">Värmen är en grov uppskattning: ${nf(K.heat_kw || 6, 0)} kW vid ${nf(K.full_temp || 90, 0)} °C i utblåset, linjärt ner mot rumstemperaturen (≈ ${nf(a.base, 0)} °C), högst ${nf(K.max_kw || 9, 0)} kW. Eldar räknas från ${nf(K.burn || 40, 0)} °C.</p>`;
  }

  // Sida 1: elkostnad och sparat med solel idag. Sida 2: kostnaden i detalj + solen i år. Sida 3: energi idag.
  let moneyData = null;
  async function loadMoney() {
    try { moneyData = await fetch('api/money', { cache: 'no-store' }).then(r => r.ok ? r.json() : null); } catch {}
    refresh();
  }
  const kr = (v, d = 2) => v == null ? '–' : nf(v, d);
  function moneyCalc() {
    const inn = num(cfg.grid_in_today), costIn = num(cfg.cost_in_today), sold = num(cfg.sold_today);
    const fee = num(cfg.net_fee), feeTax = num(cfg.net_fee_tax);
    const now = new Date(), days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const fixedMonth = num(cfg.fixed_fees) ?? (Number(cfg.fixed_fees_month) || null);
    const fixed = fixedMonth > 0 ? fixedMonth / days : null;
    const transfer = inn != null && fee != null ? inn * fee : null;
    const tax = inn != null && fee != null && feeTax != null ? inn * Math.max(0, feeTax - fee) : null;
    const energy = costIn != null && transfer != null && tax != null ? Math.max(0, costIn - transfer - tax) : null;
    const spent = costIn != null ? costIn - (sold || 0) + (fixed || 0) : num(cfg.cost_today);
    // Sparat idag = egen solel värderad till totalpriset (löpande sensor minus värdet vid midnatt)
    const base = moneyData && moneyData.base || {};
    const save = num(cfg.solar_saving), sb = base[cfg.solar_saving];
    const savedToday = save != null && sb != null ? Math.max(0, save - sb) : null;
    const pv = num(cfg.pv_today), out = num(cfg.grid_out_today);
    const self = pv != null && out != null ? Math.max(0, pv - out) : null;
    return { self, inn, sold, fixed, transfer, tax, energy, spent, savedToday, y: moneyData && moneyData.year, fc: forecast(costIn, sold) };
  }
  // Prognos för hela dagen: det som redan kostat + resten av dagens timmar, där varje timme får
  // snittförbrukningen för samma timme senaste veckan gånger dagens timpris (Nord Pool).
  function forecast(costIn, sold) {
    const P = moneyData && moneyData.profile;
    if (!P || !P.days || costIn == null) return null;
    const s = st(cfg.price), a = s ? s.attributes : {};
    const arr = Array.isArray(a.today) ? a.today.map(Number) : [];
    if (arr.length < 24) return null;
    const per = arr.length / 24, price = Array.from({ length: 24 }, (_, h) => {
      const xs = arr.slice(h * per, (h + 1) * per).filter(Number.isFinite); return xs.length ? xs.reduce((x, y) => x + y, 0) / xs.length : null; });
    // Hur väl priset stämmer mot kostnadssensorn idag (påslag, avrundning). Nära 1 om båda bygger på samma pris.
    let c = 0, e = 0; for (const h of P.done || []) if (price[h] != null) { c += P.today_cost[h] || 0; e += (P.today_in[h] || 0) * price[h]; }
    const k = e > 1 ? Math.min(1.6, Math.max(0.6, c / e)) : 1;
    const now = new Date(), cur = now.getHours(), left = 1 - (now.getMinutes() * 60 + now.getSeconds()) / 3600;
    let restKr = 0, restKwh = 0, restComp = 0;
    for (let h = cur; h < 24; h++) {
      const f = h === cur ? left : 1, kwh = (P.in[h] || 0) * f;
      restKwh += kwh; restKr += kwh * (price[h] ?? (price.filter(x => x != null).reduce((x, y) => x + y, 0) / 24)) * k; restComp += (P.comp[h] || 0) * f;
    }
    const total = costIn - (sold || 0) + restKr - restComp;
    return { total, restKr, restKwh, restComp, days: P.days, avg: P.day_avg, min: P.day_min, max: P.day_max, k };
  }
  function moneyPage() {
    const m = moneyCalc();
    return `<div class="k">Idag</div>
      <div class="money-top"><div class="ml">Faktisk kostnad</div><div class="v money">${kr(num(cfg.cost_today))}<small>kr</small></div></div>
      <div class="money-sub three">
        <div><span>Prognos idag</span><b class="money">${m.fc ? kr(m.fc.total, 0) : kr(m.spent)} <small>kr</small></b></div>
        <div><span>Sparat sol</span><b class="saved">${kr(m.savedToday)} <small>kr</small></b></div>
        <div><span>Egen sol</span><b class="saved">${nf(m.self)} <small>kWh</small></b></div>
      </div>`;
  }
  function detailPage() {
    const m = moneyCalc(), y = m.y;
    const row = (k, v, cls = '') => `<div class="mrow ${cls}"><span>${k}</span><b>${v}</b></div>`;
    return `<div class="eyebrow">Kostnad i detalj</div>
      <div class="mrows two">
        ${row('Köpt från nätet', `${nf(m.inn)} <small>kWh</small>`)}
        ${row('Elpris', `${kr(m.energy)} <small>kr</small>`)}
        ${row('Nätavgift', `${kr(m.transfer)} <small>kr</small>`)}
        ${row('Skatt och avgifter', `${kr(m.tax)} <small>kr</small>`)}
        ${m.fixed != null ? row('Fasta avgifter', `${kr(m.fixed)} <small>kr</small>`) : ''}
        ${row('Såld el', `${m.sold ? '−' + kr(m.sold) : kr(m.sold)} <small>kr</small>`, 'neg')}
      </div>
      ${m.fc ? `<div class="mfc"><div class="eyebrow">Prognos för hela dagen</div><div class="mrows two">
        ${row('Kostat hittills', `${kr(num(cfg.cost_today))} <small>kr</small>`)}
        ${row(`Kvar idag ≈ ${nf(m.fc.restKwh, 0)} kWh`, `+${kr(m.fc.restKr - m.fc.restComp)} <small>kr</small>`)}
        ${row('Prognos hela dagen', `${kr(m.fc.total, 0)} <small>kr</small>`)}
        ${m.fixed != null ? row('Med fasta avgifter', `${kr(m.fc.total + m.fixed, 0)} <small>kr</small>`) : ''}
        ${m.fc.avg != null ? row(`Snitt per dag, ${m.fc.days} dagar`, `${kr(m.fc.avg, 0)} <small>kr</small>`) : ''}
        ${m.fc.min != null ? row('Billigast / dyrast dag', `${kr(m.fc.min, 0)} / ${kr(m.fc.max, 0)} <small>kr</small>`) : ''}
      </div><div class="mnote">Resten av dagen räknas med hur mycket ni brukar köpa varje timme (snitt senaste ${m.fc.days} dagarna) gånger dagens timpris.</div></div>` : ''}
      <div class="myear"><span>Solen har gett i år</span><b>${y ? nf(y.total_kr, 0) : '–'} <small>kr</small></b></div>
      <div class="mnote">${y ? `${y.year} · använd ${nf(y.self_kr, 0)} + såld ${nf(y.sold_kr, 0)} kr` : 'Räknas från statistiken …'}</div>`;
  }
  // Sida 3: energi idag
  function energyPage() {
    const cost = num(cfg.cost_today), inn = num(cfg.grid_in_today), out = num(cfg.grid_out_today);
    const pv = num(cfg.pv_today), use = num(cfg.load_today);
    const self = pv != null && out != null ? Math.max(0, pv - out) : null;
    return `<div class="k">Idag / energi</div>
      <div class="cost"><div><div class="s">Elkostnad</div><div class="v money">${nf(cost, 2)}<small>kr</small></div></div>
        <div><div class="s">Egen sol använd</div><div class="v saved">${nf(self)}<small>kWh</small></div></div></div>
      <div class="row"><span>Förbrukat<b>${nf(use)} kWh</b></span><span>Sol<b>${nf(pv)} kWh</b></span>
        <span>Köpt<b>${nf(inn)} kWh</b></span><span>Sålt<b>${nf(out)} kWh</b></span></div>`;
  }

  // Elprisgraf som i HA-kortet price-graph-card: trappsteg, idag och imorgon efter varandra, färg efter prisnivå,
  // bleka passerade timmar, nu-punkt och lägst/högst. view: today | tomorrow | both. Ritas i en fast viewBox (W×H).
  function priceGraph(today, tom, o = {}) {
    const view = !tom.length ? 'today' : o.view || 'both', W = o.W || 300, H = o.H || 120, id = o.id || 'pg';
    const m0 = new Date(); m0.setHours(0, 0, 0, 0);
    const day = (arr, d) => { const t0 = new Date(m0); t0.setDate(t0.getDate() + d); const t1 = new Date(t0); t1.setDate(t1.getDate() + 1); const len = (t1 - t0) / arr.length;
      return arr.map((v, i) => ({ s: t0.getTime() + i * len, e: t0.getTime() + (i + 1) * len, v })); };
    const pts = view === 'today' ? day(today, 0) : view === 'tomorrow' ? day(tom, 1) : day(today, 0).concat(day(tom, 1));
    if (!pts.length) return '<div class="s">Inga priser</div>';
    const t0 = pts[0].s, t1 = pts[pts.length - 1].e, f = n => n.toFixed(1);
    const fs = o.fs || 10, L = fs * 2.6, R = 4, T = fs * 2.4, B = fs * 2;
    const X = t => L + (t - t0) / (t1 - t0) * (W - L - R);
    const vals = pts.map(p => p.v), top = Math.max(...vals), bottom = Math.min(0, ...vals);
    const step = [0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20].find(x => (top - bottom) / x <= (o.ticks || 5)) || 50;
    const yMax = Math.max(step, Math.ceil((top + step * 0.1) / step) * step), yMin = Math.floor(bottom / step) * step;
    const Y = v => T + (yMax - v) / (yMax - yMin) * (H - T - B);
    // Samma gränser som HA-kortet (kan ändras med config.house.price_levels: [billigt, dyrt, mycket dyrt])
    const [lo0, hi0, vh0] = (cfg.price_levels || [1.0, 1.75, 2.75]).map(Number);
    const CY = '#5DCAD8', AMB = '#EF9F27', RED = '#E24B4A', at = v => Math.max(0, Math.min(1, (yMax - v) / (yMax - yMin)));
    const stops = [[vh0 + 0.25, RED, .4], [vh0, AMB, .36], [hi0, AMB, .3], [lo0 + (hi0 - lo0) * .25, CY, .2], [0, CY, .02]].map(([v, c, a]) => [at(v), c, a]);
    const grad = (gid, area) => `<linearGradient id="${gid}" gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="${T}" y2="${H - B}">${stops.map(([q, c, a]) => `<stop offset="${q.toFixed(4)}" stop-color="${c}"${area ? ` stop-opacity="${a}"` : ''}/>`).join('')}</linearGradient>`;
    const d = pts.map((p, i) => `${i ? 'V' : `M${f(X(p.s))} `}${f(Y(p.v))}H${f(X(p.e))}`).join('');
    const area = `${d}V${f(Y(0))}H${f(X(pts[0].s))}Z`;
    let ax = '';
    for (let i = 0; i <= Math.round((yMax - yMin) / step); i++) { const v = yMin + i * step;
      ax += `<line class="pgg" x1="${L}" x2="${W - R}" y1="${f(Y(v))}" y2="${f(Y(v))}"/><text x="${L - 5}" y="${f(Y(v) + fs * .35)}" text-anchor="end">${nf(v, step === 0.25 ? 2 : step < 1 ? 1 : 0)}</text>`; }
    ax += `<text x="${L - 5}" y="${f(T - fs * 1.3)}" text-anchor="end">kr</text>`;
    const days = view === 'both' ? 2 : 1, every = o.every || (days === 2 ? (W < 560 ? 6 : 4) : (W < 300 ? 6 : 4));
    for (let k = 0; k < days; k++) {
      const m = new Date(t0); m.setDate(m.getDate() + k); const m1 = new Date(m); m1.setDate(m1.getDate() + 1);
      for (let h = 0; h < 24; h += every) { const x = X(new Date(m).setHours(h)); ax += `<text x="${f(x)}" y="${H - fs * .45}" text-anchor="${h || k ? 'middle' : 'start'}">${String(h).padStart(2, '0')}</text>`; }
      ax += `<text class="pgd" x="${f((X(m.getTime()) + X(m1.getTime())) / 2)}" y="${f(T - fs * 1.3)}" text-anchor="middle">${view === 'tomorrow' || k ? 'Imorgon' : 'Idag'}</text>`;
      if (k) ax += `<line class="pgs" x1="${f(X(m.getTime()))}" x2="${f(X(m.getTime()))}" y1="${f(T - fs * .8)}" y2="${H - B}"/>`;
    }
    const now = Date.now(), find = t => pts.find(p => t >= p.s && t < p.e), cur = find(now);
    const xNow = Math.max(L, Math.min(W - R, X(now)));
    const lo = pts.reduce((a, p) => p.v < a.v ? p : a), hi = pts.reduce((a, p) => p.v > a.v ? p : a);
    const mark = (p, up) => { const x = X((p.s + p.e) / 2), y = Y(p.v), tx = Math.max(L + 13, Math.min(W - R - 13, x)), below = !up && y + fs * 1.6 < H - B;
      return `<circle cx="${f(x)}" cy="${f(y)}" r="2.5" class="pgm"/><text class="pge" x="${f(tx)}" y="${f(below ? y + fs * 1.4 : y - fs * .7)}" text-anchor="middle">${nf(p.v, 2)}</text>`; };
    const hov = o.hover != null ? find(o.hover) : null;
    const dot = (x, v, halo) => `${halo ? `<circle cx="${f(x)}" cy="${f(Y(v))}" r="${fs * 1.2}" fill="url(#${id}l)" opacity=".3"/>` : ''}<circle cx="${f(x)}" cy="${f(Y(v))}" r="${fs * .5}" fill="url(#${id}l)" class="pgdot"/>`;
    const vline = (x, w) => `<line class="pgv" x1="${f(x)}" x2="${f(x)}" y1="${T}" y2="${H - B}" stroke-width="${w}"/>`;
    const svg = `<svg class="pgraph" viewBox="0 0 ${W} ${H}" data-t0="${t0}" data-t1="${t1}" data-l="${L}" data-r="${R}" role="img" aria-label="Elpris, lägst ${nf(lo.v, 2)} kr, högst ${nf(hi.v, 2)} kr" style="--pfs:${fs}px">
      <defs>${grad(id + 'l', false)}${grad(id + 'a', true)}<clipPath id="${id}p"><rect x="0" y="0" width="${f(xNow)}" height="${H}"/></clipPath><clipPath id="${id}n"><rect x="${f(xNow)}" y="0" width="${f(W - xNow)}" height="${H}"/></clipPath></defs>
      ${ax}${[['p', .45], ['n', 1]].map(([k, op]) => `<g clip-path="url(#${id}${k})" opacity="${op}"><path d="${area}" fill="url(#${id}a)"/><path d="${d}" fill="none" stroke="url(#${id}l)" stroke-width="2" stroke-linejoin="round"/></g>`).join('')}
      ${cur ? vline(X(now), 2) : ''}${hov ? '' : mark(hi, true) + (lo.v < hi.v ? mark(lo, false) : '')}${cur ? dot(X(now), cur.v, !hov) : ''}
      ${hov ? vline(X((hov.s + hov.e) / 2), 1) + dot(X((hov.s + hov.e) / 2), hov.v, false) : ''}</svg>`;
    const info = hov || cur, tm = t => new Date(t).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
    const read = info ? `${hov && days === 2 ? (hov.s >= new Date(t0).setDate(new Date(t0).getDate() + 1) ? 'Imorgon ' : 'Idag ') : hov ? '' : 'Nu '}${tm(info.s)}–${tm(info.e)}<b>${nf(info.v, 2)} kr</b>` : '';
    return o.read ? { svg, read } : svg;
  }
  function priceSpark(arr, tom = []) {
    if (!arr.length) return '<div class="s">Inga priser</div>';
    const all = arr.concat(tom), lo = Math.min(...all), hi = Math.max(...all);
    return priceGraph(arr, tom, { id: 'pgb', W: 300, H: 104, fs: 10, ticks: 4, every: 6 }) +
      `<div class="lohi"><span>Lägst ${nf(lo, 2)}</span><span class="hi">Högst ${nf(hi, 2)}</span></div>`;
  }

  // ---------- Rendera rutor ----------
  function buildBoxes() {
    boxesEl.innerHTML = '';
    for (const id of ['nat', 'sol', 'hus', 'ftx', 'vv', 'vp', 'vader', 'ladd', 'ev6', 'batt', 'elpris', 'kostnad', 'kamin', 'match']) {
      if (id === 'batt' && !cfg.battery) continue;
      const el = document.createElement('div');
      el.className = 'box ' + (BOX[id].cls || '');
      el.dataset.id = id;
      el.style.setProperty('--i', boxesEl.children.length);
      el.tabIndex = 0;
      el.addEventListener('click', e => {
        // Kapslar (inställningen box_pills): första trycket fäller ut kapseln, nästa öppnar panelen
        if (!editing && !el._dragged && el.classList.contains('pill') && openPill !== id) { e.stopPropagation(); openPill = id; clearTimeout(pillT); pillT = setTimeout(() => { openPill = null; renderBoxes(); }, 20000); renderBoxes(); return; }
        if (!editing && !el._dragged && BOX[id].drawer) openDrawer(BOX[id].drawer); el._dragged = false; });
      el.addEventListener('keydown', e => { if (e.key === 'Enter' && BOX[id].drawer && !editing) openDrawer(BOX[id].drawer); });
      el.addEventListener('pointerdown', e => startBoxDrag(e, id, el));
      el.addEventListener('mouseenter', () => highlight(BOX[id].drawer, true));
      el.addEventListener('mouseleave', () => highlight(BOX[id].drawer, false));
      boxesEl.appendChild(el);
    }
    placeBoxes();
  }
  function placeBoxes() {
    for (const el of boxesEl.children) {
      const b = posOf(el.dataset.id);
      el.style.left = b.x + '%'; el.style.top = b.y + '%'; el.style.setProperty('--bs', sizeOf(el.dataset.id));
    }
    fitBoxes();
  }
  // Rutor som blivit högre än platsen de sparats på flyttas upp så att de håller sig inne i bilden
  function fitBoxes() {
    const H = boxesEl.clientHeight; if (!H || editing) return;
    for (const el of boxesEl.children) {
      const b = posOf(el.dataset.id);
      // EV6-rutan utan sparad plats läggs direkt ovanför laddboxen, var den än står
      if (b.auto && el.dataset.id === 'ev6') {
        const ladd = boxesEl.querySelector('.box[data-id="ladd"]'), lb = posOf('ladd');
        if (ladd && lb) { const bottom = Math.min(Math.min(lb.y, ladd.offsetTop / H * 100) - 1.5, b.anchor[1] - 4); b.x = lb.x; b.y = Math.max(0, bottom - el.offsetHeight / H * 100); }
      }
      const maxTop = (H - el.offsetHeight * scaleNow(el)) / H * 100 - 1.5;
      el.style.top = Math.max(0, Math.min(b.y, maxTop)) + '%';
    }
  }
  // Mobilen (iPhone): när en ruta ritades om hoppade sidan upp till toppen. Rutor som inte ändrats
  // rörs inte längre, och om sidan ändå hoppar när rutorna ritas om läggs den tillbaka där den var.
  function keepScroll(y0) {
    if (y0 < 150) return;
    const fix = () => { if (y0 - window.scrollY > 150) window.scrollTo(0, y0); };
    fix(); requestAnimationFrame(fix);
  }
  // Kapslar: små runda rutor med ikon och värde. Den som är utfälld visar hela rutans innehåll.
  let openPill = null, pillT = null;
  document.addEventListener('click', e => { if (openPill && !e.target.closest('.box')) { openPill = null; renderBoxes(); } });
  function pillOf(id, def, r) {
    if (r.custom) return r.pill || null;
    const io = r.io && r.io[0];
    const sub = r.ps || r.s || (io && io[1] != null ? `${io[2]} ${nf(io[1])} kWh` : '');
    return { v: r.v, u: r.u, s: (r.title || def.title) + (sub ? ' · ' + sub : '') };
  }
  // Layout på översikten (inställningen box_layout, inte kiosken):
  //  band = sol, batteri, huset och elnät som stora rutor i en rad ovanför fotot med pilar för flödet,
  //  four = samma fyra som stora rutor på fotot med streck till huset. Resten blir kapslar i båda.
  const BAND = ['sol', 'batt', 'hus', 'nat'];
  // I kiosken finns ingen rad ovanför bilden: där ligger energirutorna på bilden även med Energiraden överst.
  const KIOSK = document.body.classList.contains('kiosk');
  const mode = () => { const m = SET.box_layout || 'standard'; return KIOSK && m === 'band' ? 'four' : m; };
  const bandOn = () => mode() === 'band' && !!$('eband');
  const fourOn = () => mode() === 'four';
  // Standardplatser i Fyra stora: de stora rutorna runt huset, kapslarna längs kanterna så att inget hamnar under en stor ruta
  const FOUR = { nat: { x: 24, y: 3 }, sol: { x: 48, y: 3 }, batt: { x: 76, y: 12 }, hus: { x: 38, y: 64 },
    vader: { x: 1.5, y: 24.5 }, ftx: { x: 1.5, y: 34.5 }, vv: { x: 1.5, y: 44.5 }, elpris: { x: 1.5, y: 55 }, kostnad: { x: 61, y: 64 },
    vp: { x: 84, y: 3 }, ev6: { x: 84, y: 45 }, ladd: { x: 84, y: 60 }, kamin: { x: 84, y: 76 }, match: { x: 84, y: 88 } };
  let fourWas = null, modeWas = null;
  const NOPILL = ['elpris', 'kostnad']; // alltid vanliga rutor (Patrik 2027-01-01)
  // Varje layout har egna platser för rutorna (layout.views[läge][id] = {x, y}); punkterna på huset delas.
  // Vanlig använder layout.boxes som förut. Saknas en plats gäller Fyra-standarden och sedan den vanliga platsen.
  // Storlek per ruta (0.78.0): s i samma objekt som platsen, 1 = normal. Gäller inte mobilens rutnät.
  const sizeOf = id => { const v = posOf(id); return v && v.s > 0 ? v.s : 1; };
  const scaleNow = el => (getComputedStyle(el).scale || 'none') === 'none' ? 1 : parseFloat(getComputedStyle(el).scale) || 1;
  // Platsobjektet som redigeras: i Energiraden/Fyra stora skapas en egen kopia för layouten
  function ownPos(id) {
    const m = mode(), cur = posOf(id);
    if (m === 'standard') return layout.boxes[id];
    const v = (layout.views = layout.views || {})[m] = layout.views[m] || {};
    return v[id] = v[id] || { x: cur.x, y: cur.y, ...(cur.s ? { s: cur.s } : {}) };
  }
  function posOf(id) {
    const m = mode(), own = m !== 'standard' && layout.views && layout.views[m] && layout.views[m][id];
    const b = layout.boxes[id] || DEFAULT.boxes[id];
    if (m === 'standard') return b;
    return own || (m === 'four' && FOUR[id]) || b;
  }
  function renderBand() {
    const eb = $('eband'), on = bandOn();
    document.body.classList.toggle('band', on); document.body.classList.toggle('pills', !!SET.box_pills || on || fourOn());
    if (!eb) return;
    if (eb.hidden === on) eb.hidden = !on;
    if (!on) { eb._h = ''; return; }
    const ids = BAND.filter(id => id !== 'batt' || cfg.battery);
    const tiles = ids.map(id => {
      const def = BOX[id], r = def.render(), io = r.io && r.io[0];
      const sub = [r.s, io && io[1] != null ? `${io[2]} ${nf(io[1])} kWh` : '', r.s2].filter(Boolean).join(' · ');
      return `<button class="etile" data-id="${id}" data-drawer="${def.drawer}" type="button"><div class="k">${BOX_ICON[id] || ''}${esc(r.title || def.title)}</div>
        <div class="v${r.vc ? ' ' + r.vc : ''}">${r.v}<small>${esc(r.u)}</small></div>${r.g || (r.soc != null ? `<div class="gbar"><span style="width:${Math.max(0, Math.min(100, r.soc))}%"></span></div>` : '')}<div class="s">${esc(sub)}</div></button>`;
    });
    // Pilar mellan rutorna: lyser när el flyttas åt det hållet
    const solW = num(cfg.solar), bm = cfg.battery ? battMode(battW()) : null, g = num(cfg.grid);
    const arr = (dir, act) => `<i class="earr${act ? ' on' : ''}" aria-hidden="true">${dir}</i>`;
    const parts = [];
    ids.forEach((id, i) => {
      parts.push(tiles[i]);
      const nx = ids[i + 1]; if (!nx) return;
      if (id === 'sol') parts.push(arr('›', solW > 20));
      else if (id === 'batt') parts.push(bm === 'in' ? arr('‹', true) : arr('›', bm === 'out'));
      else if (id === 'hus') parts.push(g < -30 ? arr('›', true) : arr('‹', g > 30));
    });
    const html = parts.join('');
    if (eb._h !== html) { eb._h = html; eb.innerHTML = html; eb.style.setProperty('--n', ids.length); }
  }
  document.addEventListener('click', e => { const t = e.target.closest('.etile'); if (t && t.dataset.drawer) openDrawer(t.dataset.drawer); });
  function renderBoxes() {
    renderBand();
    const band = bandOn(), four = fourOn();
    document.body.classList.toggle('four', four);
    if (four !== fourWas || mode() !== modeWas) { fourWas = four; modeWas = mode(); placeBoxes(); if (editing) buildHandles(); }
    const y0 = window.scrollY, pills = !!SET.box_pills || band || four;
    for (const el of boxesEl.children) {
      const def = BOX[el.dataset.id], r = def.render();
      el._flow = r.flow || null;
      const hide = (!!r.hide && !editing) || (band && BAND.includes(el.dataset.id)); if (el.hidden !== hide) el.hidden = hide;
      let html;
      if (r.custom) html = r.custom;
      else html = `<div class="k${r.tag ? ' tagged' : ''}">${esc(r.title || def.title)}${r.tag ? `<em title="${esc(r.tag[1])}">${esc(r.tag[0])}</em>` : ''}</div><div class="v${r.vc ? ' ' + r.vc : ''}">${r.v}<small>${r.u}</small></div>${r.g || ''}${r.io ? ioRow(r.io) : `<div class="s${r.sc ? ' ' + r.sc : ''}">${esc(r.s || '')}</div>`}${r.s2 ? `<div class="s s2">${esc(r.s2)}</div>` : ''}` +
        (r.soc != null ? `<div class="soc"><span style="width:${Math.max(0, Math.min(100, r.soc))}%"></span>${r.mark != null ? `<i style="left:${Math.max(0, Math.min(100, r.mark))}%"></i>` : ''}</div>${r.socLabel === false ? '' : `<div class="s">EV6 ${Math.round(r.soc)} %</div>`}` : '');
      // Liten ikon framför rubriken; väderrutan får ikonen för aktuellt väder
      const id = el.dataset.id;
      const ic = id === 'vader' ? (st(cfg.outdoor) ? wxIcon(st(cfg.outdoor).state, 'bi wx') : '') : BOX_ICON[id];
      const big = four && BAND.includes(id); el.classList.toggle('big', big);
      const pl = pills && !big && !NOPILL.includes(id) ? pillOf(id, def, r) : null;
      if (pl) html = `<div class="pline"><span class="pico">${ic || ''}</span><span class="ptxt"><b class="v${r.vc ? ' ' + r.vc : ''}">${pl.v}<small>${esc(pl.u)}</small></b>${(() => { const i = String(pl.s || '').indexOf(' · '); return i < 0 ? `<em>${esc(pl.s)}</em>` : `<em>${esc(pl.s.slice(0, i))}</em><em class="p2">${esc(pl.s.slice(i + 3))}</em>`; })()}</span></div><div class="pfull">${html}</div>`;
      el.classList.toggle('pill', !!pl); el.classList.toggle('open', !!pl && openPill === id);
      if (html === el._html && ic === el._ic) continue;
      el._html = html; el._ic = ic;
      el.innerHTML = html;
      const k = el.querySelector('.k');
      if (k && ic && !pl) k.insertAdjacentHTML('afterbegin', ic);
    }
    keepScroll(y0);
    fitBoxes(); drawWires(); renderLocks(); renderTemps(); renderSmoke(); renderBatt();
    window.dispatchEvent(new CustomEvent('obs-render'));
  }

  // ---------- Klickytor ----------
  const HOT_TITLES = { solar: 'Solpaneler', house: 'Huset – planritning', veranda: 'Uterummet', garage: 'Garage / laddbox', heatpump: 'Värmepump' };
  // Skimmer över solpanelerna när de producerar: ett varmt sken och en ljusstrimma som sveper över taket.
  // Styrkan följer effekten i förhållande till anläggningens toppeffekt (solar_kwp, standard 14 kW).
  function pvFxSvg() {
    const h = layout.hotspots.solar; if (!h) return '';
    const pts = h.points.map(q => q.join(',')).join(' ');
    const xs = h.points.map(q => q[0]), ys = h.points.map(q => q[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), w = x1 - x0 + 14;
    return `<defs><clipPath id="pvclip"><polygon points="${pts}"/></clipPath>
      <linearGradient id="pvband" x1="0" x2="1"><stop offset="0" stop-color="#fff3d6" stop-opacity="0"/><stop offset=".5" stop-color="#fff6e0" stop-opacity=".75"/><stop offset="1" stop-color="#fff3d6" stop-opacity="0"/></linearGradient></defs>
      <g class="pvfx" clip-path="url(#pvclip)" aria-hidden="true"><polygon class="pvglow" points="${pts}"/>
      <polygon class="pvband" fill="url(#pvband)" points="${x0 - 9},${y0} ${x0 - 2},${y0} ${x0 - 5},${y1} ${x0 - 12},${y1}"><animateTransform attributeName="transform" type="translate" values="0 0;${w} 0;${w} 0" keyTimes="0;.55;1" dur="7s" repeatCount="indefinite"/></polygon></g>`;
  }
  function pvFx() {
    const g = hot.querySelector('.pvfx'); if (!g) return;
    const w = num(cfg.solar), kwp = (+cfg.solar_kwp || 14) * 1000, f = !SET.solar_shimmer || w == null || w < 50 ? 0 : Math.min(1, w / kwp);
    g.style.opacity = f ? (0.3 + 0.7 * Math.sqrt(f)).toFixed(2) : '0';
    g.style.setProperty('--pv', f.toFixed(2));
  }
  function buildHot() {
    hot.innerHTML = pvFxSvg();
    // Stora ytor först, så att mindre ytor (t.ex. solpanelerna på taket) hamnar överst och går att klicka på
    const area = pts => Math.abs(pts.reduce((a, p, i) => { const q = pts[(i + 1) % pts.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
    const entries = Object.entries(layout.hotspots).sort((a, b) => area(b[1].points) - area(a[1].points));
    for (const [id, h] of entries) {
      const p = document.createElementNS(SVGNS, 'polygon');
      p.setAttribute('points', h.points.map(q => q.join(',')).join(' '));
      p.dataset.id = id;
      const t = document.createElementNS(SVGNS, 'title'); t.textContent = HOT_TITLES[id] || id; p.appendChild(t);
      p.addEventListener('click', () => { if (editing) return; if (id === 'house' && window.ObsPlan) return window.ObsPlan.open(); openDrawer(id); });
      p.addEventListener('mouseenter', () => boxHighlight(id, true));
      p.addEventListener('mouseleave', () => boxHighlight(id, false));
      hot.appendChild(p);
    }
  }
  function highlight(drawerId, on) {
    const p = hot.querySelector(`polygon[data-id="${drawerId}"]`); if (p) p.classList.toggle('hl', on);
  }
  function boxHighlight(drawerId, on) {
    for (const el of boxesEl.children) if (BOX[el.dataset.id].drawer === drawerId) el.classList.toggle('hl', on);
  }

  // ---------- Linjer med flödespulser ----------
  // ---------- Låsikoner på dörrarna i fotot ----------
  const LOCK_SVG = {
    locked: '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
    unlocked: '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/></svg>',
  };
  const LOCK_L = { locked: 'Låst', unlocked: 'Olåst', locking: 'Låser …', unlocking: 'Låser upp …', jammed: 'Fastnat', open: 'Öppen', opening: 'Öppnar …', unavailable: 'Ej nåbar', unknown: 'Okänt' };
  function renderLocks() {
    const D = cfg.door; if (!D || !Array.isArray(D.markers)) return;
    let wrap = $('locks');
    if (!wrap) { wrap = document.createElement('div'); wrap.id = 'locks'; wrap.className = 'locks'; stage.appendChild(wrap); }
    const html = D.markers.map(m => {
      const s = st(m.entity), state = s ? s.state : 'unknown';
      const cls = state === 'locked' ? 'ok' : state === 'unlocked' || state === 'open' || state === 'jammed' ? 'warn' : 'mid';
      return `<button class="lockm ${cls}" data-lock="${esc(m.entity)}" data-state="${esc(state)}" title="${esc(m.name || '')}: ${esc(LOCK_L[state] || state)}" aria-label="${esc(m.name || 'Lås')}: ${esc(LOCK_L[state] || state)}">${state === 'locked' ? LOCK_SVG.locked : LOCK_SVG.unlocked}</button>`;
    }).join('');
    if (wrap._h !== html) { wrap.innerHTML = html; wrap._h = html; placeLocks(); }
  }
  // Växelriktaren och hembatteriet står i förrådet: bilden ligger halvgenomskinlig på väggen, med överkanten mitt under batteriboxens punkt.
  // Nivån lyser i batteriskåpet, och växelriktarens display visar laddnivån. Flyttas genom att dra punkten i Redigera layout.
  function renderBatt() {
    const B = cfg.battery; let el = $('battimg');
    if (!B) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement('div'); el.id = 'battimg'; el.className = 'battimg'; el.setAttribute('role', 'button'); el.tabIndex = -1;
      el.innerHTML = `<img src="foto/vaxel-batteri.png" alt="" draggable="false"><i class="lvl"></i><b class="disp"></b>`;
      el.addEventListener('click', e => { if (editing) return; e.stopPropagation(); openDrawer('battery'); });
      stage.appendChild(el);
    }
    const pl = window.ObsBatt && num(B.soc) == null ? window.ObsBatt.read(B, st) : null;
    const soc = num(B.soc) ?? (pl ? pl.pct : null), mode = battMode(battW());
    el.style.setProperty('--soc', soc == null ? 0 : Math.max(0, Math.min(100, soc)) / 100);
    el.style.setProperty('--bh', (Number(B.img_height) || 10) + '%');
    el.style.setProperty('--bo', Number(B.img_opacity) || 0.55);
    el.classList.toggle('in', mode === 'in'); el.classList.toggle('out', mode === 'out');
    el.querySelector('.disp').textContent = soc == null ? '–' : Math.round(soc) + '%';
    el.title = `Batteri ${soc == null ? '–' : Math.round(soc) + ' %'}`;
    placeBatt();
  }
  function placeBatt() {
    const el = $('battimg'); if (!el) return;
    const b = layout.boxes.batt || DEFAULT.boxes.batt, p = b && b.anchor; if (!p) return;
    const c = parseFloat(stage.style.getPropertyValue('--crop')) || 0;
    el.style.left = ((p[0] / 100 - c) / (1 - 2 * c) * 100) + '%'; el.style.top = p[1] + '%';
  }
  // Rök ur skorstenen när kaminen eldar (startpunkt = kaminrutans punkt, dras i Redigera layout)
  let stoveBurning = false;
  function renderSmoke() {
    const K = cfg.stove; let el = $('smoke');
    if (!K) return;
    if (!el) { el = document.createElement('div'); el.id = 'smoke'; el.className = 'smoke'; el.setAttribute('aria-hidden', 'true'); el.innerHTML = '<i></i><i></i><i></i><i></i><i></i><i></i>'; stage.appendChild(el); }
    const t = num(K.temp), thr = K.burn || 40, full = K.full || 75;
    const lvl = stoveBurning && t != null ? Math.max(0.35, Math.min(1, (t - thr) / (full - thr) + 0.35)) : 0;
    el.hidden = !lvl; el.style.setProperty('--lvl', lvl.toFixed(2));
    const b = (layout.boxes.kamin || DEFAULT.boxes.kamin), p = b && b.anchor; if (!p) return;
    const c = parseFloat(stage.style.getPropertyValue('--crop')) || 0;
    el.style.left = ((p[0] / 100 - c) / (1 - 2 * c) * 100) + '%'; el.style.top = p[1] + '%';
  }
  // Temperaturbrickor på bilden (utvalda rum), tryck öppnar alla temperaturer
  const tempPos = m => m && ((layout.temps && layout.temps[m.temp]) || m.pos);
  const tempCls = (v, m) => v == null ? 'off' : v < (m.lo ?? 18) ? 'cold' : v > (m.hi ?? 24) ? 'warm' : 'ok';
  const ROOM_IC = {
    sofa: '<path d="M4 11V8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v3"/><path d="M3 11a2 2 0 0 1 2 2v2h14v-2a2 2 0 1 1 2 2v3H3v-3a2 2 0 0 1 0-4z"/><path d="M5 18v2M19 18v2"/>',
    bed: '<path d="M3 18V6M3 14h18v4M21 18v-5a3 3 0 0 0-3-3h-7v4"/><circle cx="7" cy="11" r="1.6"/>',
    plant: '<path d="M7 15h10l-1.5 6h-7z"/><path d="M12 15V9M12 11c-3 0-5-2-5-5 3 0 5 2 5 5zM12 9c0-3 2-5 5-5 0 3-2 5-5 5z"/>',
    garage: '<path d="M3 21V9l9-5 9 5v12"/><path d="M7 21v-8h10v8M7 16h10"/>',
    toilet: '<path d="M6 3h5v7H6zM4 10h14a4 4 0 0 1-4 5l1 6H9l1-6a6 6 0 0 1-6-5z"/>',
    bath: '<path d="M3 12h18v2a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5zM6 12V5.5a2 2 0 0 1 4 0M7 19l-1 2M17 19l1 2"/>',
    kid: '<circle cx="12" cy="7" r="3"/><path d="M6 21v-3a6 6 0 0 1 12 0v3"/><path d="M9.5 6.5h.01M14.5 6.5h.01"/>',
  };
  function renderTemps() {
    const P = cfg.temp_pins; if (!Array.isArray(P) || !P.length) return;
    let wrap = $('tpins');
    if (!wrap) { wrap = document.createElement('div'); wrap.id = 'tpins'; wrap.className = 'tpins'; stage.appendChild(wrap); }
    const html = P.map(m => { const v = num(m.temp); return `<button class="tpin ${tempCls(v, m)}" data-tpin="${esc(m.temp)}" title="${esc(m.name)}" aria-label="${esc(m.name)}: ${v == null ? 'okänt' : nf(v) + ' grader'}">${ROOM_IC[m.icon] ? `<svg viewBox="0 0 24 24" aria-hidden="true">${ROOM_IC[m.icon]}</svg>` : '<i></i>'}<b>${v == null ? '–' : nf(v)}°</b></button>`; }).join('');
    if (wrap._h !== html) { wrap.innerHTML = html; wrap._h = html; placeTemps(); }
  }
  function placeTemps() {
    const wrap = $('tpins'), P = cfg.temp_pins; if (!wrap || !P) return;
    const c = parseFloat(stage.style.getPropertyValue('--crop')) || 0;
    wrap.querySelectorAll('.tpin').forEach((el, i) => {
      const pos = tempPos(P[i]); if (!pos) return;
      el.style.left = ((pos[0] / 100 - c) / (1 - 2 * c) * 100) + '%'; el.style.top = pos[1] + '%';
    });
  }
  // tap a pin = all temperatures, hold (0.5 s) = history for that sensor
  let pinHold = null, pinHeld = false;
  const pinStop = () => { if (pinHold) { clearTimeout(pinHold.t); pinHold = null; } };
  stage.addEventListener('pointerdown', e => {
    const b = e.target.closest('.tpin'); if (!b) return;
    pinStop(); pinHeld = false;
    pinHold = { x: e.clientX, y: e.clientY, t: setTimeout(() => { pinHold = null; pinHeld = Date.now(); if (navigator.vibrate) try { navigator.vibrate(15); } catch {} openTemp(b.dataset.tpin); }, 500) };
  });
  stage.addEventListener('pointermove', e => { if (pinHold && Math.hypot(e.clientX - pinHold.x, e.clientY - pinHold.y) > 10) pinStop(); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(n => stage.addEventListener(n, pinStop));
  document.addEventListener('pointerup', () => { if (pinHeld) pinHeld = Date.now(); }, true);
  stage.addEventListener('contextmenu', e => { if (e.target.closest('.tpin')) e.preventDefault(); });
  stage.addEventListener('click', e => { const b = e.target.closest('.tpin'); if (!b) return; e.stopPropagation(); openDrawer('temps'); });
  // swallow the click that follows a long press so it cannot hit the drawer behind the finger
  document.addEventListener('click', e => { if (pinHeld && Date.now() - pinHeld < 800) { pinHeld = false; e.preventDefault(); e.stopPropagation(); } }, true);
  const lockPos = m => m && ((layout.locks && layout.locks[m.entity]) || m.pos);
  function placeLocks(sr) {
    const wrap = $('locks'), D = cfg.door; if (!wrap || !D) return;
    const c = parseFloat(stage.style.getPropertyValue('--crop')) || 0;
    wrap.querySelectorAll('.lockm').forEach((el, i) => {
      const m = D.markers[i]; const pos = lockPos(m); if (!pos) return;
      el.style.left = ((pos[0] / 100 - c) / (1 - 2 * c) * 100) + '%'; el.style.top = pos[1] + '%';
    });
  }
  stage.addEventListener('click', e => {
    const b = e.target.closest('.lockm'); if (!b) return;
    e.stopPropagation();
    const D = cfg.door || {}, m = (D.markers || []).find(x => x.entity === b.dataset.lock) || {}, state = b.dataset.state, name = m.name || 'Dörren';
    if (D.items && DRAWERS.access) return openDrawer('access');
    if (state === 'locked') {
      if (D.allow_unlock !== true) return toast(`${name} är låst. Upplåsning är avstängd här.`);
      if (confirm(`Låsa upp ${name.toLowerCase()}?`)) sendCtl({ action: 'lock', entity: b.dataset.lock, value: 'unlock' });
    } else if (state === 'unlocked' || state === 'open') {
      if (confirm(`${name} är olåst. Låsa nu?`)) sendCtl({ action: 'lock', entity: b.dataset.lock, value: 'lock' });
    } else toast(`${name}: ${LOCK_L[state] || state}`);
  }, true);

  function drawWires() {
    if (getComputedStyle(wires).display === 'none') return;
    const sr = stage.getBoundingClientRect();
    if (!sr.width) return;
    wires.setAttribute('viewBox', `0 0 ${sr.width} ${sr.height}`);
    let out = '';
    for (const el of boxesEl.children) {
      const b = layout.boxes[el.dataset.id];
      if (!b || !b.anchor || el.hidden) continue;
      const r = el.getBoundingClientRect();
      const bx = r.left - sr.left, by = r.top - sr.top, bw = r.width, bh = r.height;
      // Beskuren bild (kioskens 10"-läge): punkterna ligger i fotots koordinater, rutorna i den synliga ytan
      const c = parseFloat(stage.style.getPropertyValue('--crop')) || 0;
      const ax = (b.anchor[0] / 100 - c) / (1 - 2 * c) * sr.width, ay = b.anchor[1] / 100 * sr.height;
      // Fäst linjen i den kant som ligger närmast punkten
      let sx, sy;
      if (ay > by + bh) { sx = Math.min(Math.max(ax, bx + 14), bx + bw - 14); sy = by + bh; }
      else if (ay < by) { sx = Math.min(Math.max(ax, bx + 14), bx + bw - 14); sy = by; }
      else { sy = Math.min(Math.max(ay, by + 10), by + bh - 10); sx = ax > bx + bw ? bx + bw : bx; }
      const vertical = sy === by + bh || sy === by;
      const dy = ay - sy, dx = ax - sx;
      // En knyck: först rakt ut från rutan, sedan diagonalt mot punkten
      const k = vertical ? [sx, sy + Math.sign(dy) * Math.min(Math.abs(dy) * .35, 40)] : [sx + Math.sign(dx) * Math.min(Math.abs(dx) * .35, 40), sy];
      const d = `M${sx.toFixed(1)},${sy.toFixed(1)} L${k[0].toFixed(1)},${k[1].toFixed(1)} L${ax.toFixed(1)},${ay.toFixed(1)}`;
      out += `<path class="base" d="${d}"/>`;
      const f = el._flow;
      if (f) {
        const sec = Math.max(.35, Math.min(2.4, 2.6 - Math.abs(f.w) / 2500));
        out += `<path class="flow ${f.cls} ${f.dir === 'out' ? 'rev' : ''}" d="${d}" style="animation-duration:${sec.toFixed(2)}s"/>`;
      }
      out += `<circle class="dot" cx="${ax}" cy="${ay}" r="5"/><circle class="dotc" cx="${ax}" cy="${ay}" r="1.8"/>`;
    }
    wires.innerHTML = out;
    placeLocks(sr); placeTemps(); renderSmoke(); placeBatt();
  }

  // ---------- Dag / natt ----------
  function applyLight() {
    const sun = st(cfg.sun);
    const night = lightMode === 'night' || (lightMode === 'auto' && sun && sun.state === 'below_horizon');
    stage.classList.toggle('night', !!night);
    document.querySelectorAll('.seg button[data-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === lightMode)));
  }
  document.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => { lightMode = b.dataset.mode; store('obs-light', lightMode); applyLight(); }));
  $('glows').innerHTML = GLOWS.map(([x, y, k]) => `<i class="${k || ''}" style="left:${x}%;top:${y}%"></i>`).join('') +
    BULBS.map(([x, y], i) => `<b class="bulb" style="left:${x}%;top:${y}%;animation-delay:${(i * 0.37) % 2}s"></b>`).join('');

  // ---------- Detaljpanel ----------
  // ---------- Solpanelernas detaljvy ----------
  let solarPeak = null;
  function bar(pct, cls = '') { const p = Math.max(0, Math.min(100, pct || 0)); return `<div class="sbar ${cls}"><span style="width:${p}%"></span></div>`; }
  const DAYS = { Monday: 'Mån', Tuesday: 'Tis', Wednesday: 'Ons', Thursday: 'Tor', Friday: 'Fre', Saturday: 'Lör', Sunday: 'Sön' };
  function forecastSection(today) {
    const fc = num(cfg.fc_today), rem = num(cfg.fc_remaining), tom = num(cfg.fc_tomorrow), peak = st(cfg.fc_peak_tomorrow);
    const sc = num(cfg.solcast_today), scRem = num(cfg.solcast_remaining), scTom = num(cfg.solcast_tomorrow);
    if (fc == null && sc == null) return '';
    const reached = fc > 0 && today != null ? today / fc * 100 : null;
    const days = [{ k: 'Imorgon', v: scTom }];
    for (let i = 3; i <= 7; i++) { const s = st(cfg['solcast_day_' + i]); days.push({ k: s ? (DAYS[s.attributes.dayname] || s.attributes.dayname || 'Dag ' + i) : 'Dag ' + i, v: num(cfg['solcast_day_' + i]) }); }
    const max = Math.max(1, ...days.map(d => d.v || 0));
    const peakTxt = peak && !['unknown', 'unavailable'].includes(peak.state) ? time(peak.state) : null;
    const cell = (k, v, u) => `<div class="sc"><span>${k}</span><b>${v}<small>${u}</small></b></div>`;
    return `<section class="sx">
      <div class="sh">Prognos</div>
      <div class="sgrid3">
        ${cell('Väntat idag', nf(fc), 'kWh')}
        ${cell('Kvar idag', nf(rem), 'kWh')}
        ${cell('Imorgon', nf(tom), peakTxt ? 'kWh · topp ' + peakTxt : 'kWh')}
      </div>
      ${reached != null ? `<div class="pbh" style="margin-top:12px"><span>Producerat av dagens prognos</span><b>${Math.round(reached)} %</b></div>${bar(reached, 'gold')}` : ''}
      <div class="ss" style="margin-top:8px">Forecast.Solar. Solcast säger ${nf(sc)} kWh idag, ${nf(scRem)} kvar och ${nf(scTom)} imorgon.</div>
      <div class="fdays">${days.map(d => `<div class="fday"><div class="fbar"><span style="height:${Math.max(3, (d.v || 0) / max * 100)}%"></span></div><b>${nf(d.v, 0)}</b><span>${esc(d.k)}</span></div>`).join('')}</div>
      <div class="ss">Kommande dagar enligt Solcast, kWh</div>
    </section>`;
  }
  function solarRich() {
    const w = num(cfg.solar), pred = num(cfg.pv_predicted), today = num(cfg.pv_today), rem = num(cfg.pv_remaining_today);
    const out = num(cfg.grid_out_today), self = today != null && out != null ? Math.max(0, today - out) : null;
    const selfPct = today > 0 && self != null ? self / today * 100 : null;
    const ofPred = pred > 50 && w != null ? w / pred * 100 : null;
    const cloud = num(cfg.cloud_cover);
    const strings = [1, 2].map(i => ({ i, w: num(cfg['solar_' + i]), v: num(cfg['pv_voltage_' + i]), a: num(cfg['pv_current_' + i]) }));
    const sum = strings.reduce((a, x) => a + (x.w || 0), 0);
    const base = moneyData && moneyData.base || {};
    const save = num(cfg.solar_saving), sb = base[cfg.solar_saving];
    const sold = num(cfg.solar_sold), slb = base[cfg.solar_sold];
    const savedToday = save != null && sb != null ? Math.max(0, save - sb) : null;
    const soldToday = sold != null && slb != null ? Math.max(0, sold - slb) : null;
    const y = moneyData && moneyData.year;
    const paid = num(cfg.solar_paid_pct), paidDate = st(cfg.solar_paid_date), earned = num(cfg.solar_earned_total), inv = num(cfg.solar_investment);
    const ac = num(cfg.ac_power), eff = w > 100 && ac != null ? ac / w * 100 : null;
    const mode = st(cfg.device_mode);
    const status = w == null ? 'Ingen data' : w < 20 ? 'Ingen produktion just nu' : ofPred == null ? 'Producerar' :
      ofPred >= 90 ? 'Producerar som väntat' : ofPred >= 60 ? 'Lite under prognosen' : 'Klart under prognosen';
    const cell = (k, v, u) => `<div class="sc"><span>${k}</span><b>${v}<small>${u}</small></b></div>`;
    return `
    <section class="sx hero">
      <div><div class="sk">Nu</div><div class="sbig">${kw(w)}<small>kW</small></div><div class="ss">${status}</div></div>
      <div class="hr">
        <div class="sk">Prognos nu</div><div class="smid">${kw(pred)}<small>kW</small></div>
        ${ofPred != null ? bar(ofPred, 'gold') + `<div class="ss">${Math.round(ofPred)} % av prognosen${cloud != null ? ` · molnighet ${Math.round(cloud)} %` : ''}</div>` : `<div class="ss">${cloud != null ? `Molnighet ${Math.round(cloud)} %` : ''}</div>`}
      </div>
    </section>
    <section class="sx">
      <div class="sh">Idag</div>
      <div class="sgrid2">
        ${cell('Producerat', nf(today), 'kWh')}
        ${cell('Topp', solarPeak ? nf(solarPeak.v / 1000, 2) : '–', solarPeak ? 'kW ' + time(new Date(solarPeak.t).toISOString()) : 'kW')}
      </div>
      <div class="split">
        <div class="splitbar"><span class="a" style="width:${selfPct ?? 0}%"></span><span class="b" style="width:${selfPct == null ? 0 : 100 - selfPct}%"></span></div>
        <div class="splitlbl"><span><i class="a"></i>Använt själv ${nf(self)} kWh${selfPct != null ? ` (${Math.round(selfPct)} %)` : ''}</span><span><i class="b"></i>Sålt ${nf(out)} kWh</span></div>
      </div>
    </section>
    ${forecastSection(today)}
    <section class="sx">
      <div class="sh">Strängar</div>
      <div class="sgrid2">
        ${strings.map(x => `<div class="str">
          <div class="strh"><span>Sträng ${x.i}</span><b>${kw(x.w)}<small>kW</small></b></div>
          ${bar(sum > 0 ? (x.w || 0) / sum * 100 : 0, x.i === 1 ? 'orange' : '')}
          <div class="strv"><span>${x.v == null ? '–' : nf(x.v, 0)} V</span><span>${x.a == null ? '–' : nf(x.a, 1)} A</span><span>${sum > 0 ? Math.round((x.w || 0) / sum * 100) : 0} %</span></div>
        </div>`).join('')}
      </div>
    </section>
    <section class="sx">
      <div class="sh">Växelriktare</div>
      <div class="sgrid3">
        ${cell('AC ut', kw(ac), 'kW')}
        ${cell('Verkningsgrad', eff == null ? '–' : nf(Math.min(eff, 100), 0), '%')}
        ${cell('Belastning', nf(num(cfg.inverter_load), 0), '%')}
        ${cell('Temperatur', nf(num(cfg.inverter_temp)), '°C')}
        ${cell('DC-buss', nf(num(cfg.bus_voltage), 0), 'V')}
        ${cell('Nät', nf(num(cfg.grid_voltage), 0) + ' V · ' + nf(num(cfg.grid_frequency), 2), 'Hz')}
      </div>
      <div class="ss">Läge: ${mode ? esc(mode.state) : '–'}</div>
    </section>
    <section class="sx">
      <div class="sh">Ekonomi</div>
      <div class="sgrid3">
        ${cell('Sparat idag', nf(savedToday, 2), 'kr')}
        ${cell('Sålt idag', nf(soldToday, 2), 'kr')}
        ${cell('Solen i år', y ? nf(y.total_kr, 0) : '–', 'kr')}
      </div>
      <div class="payback">
        <div class="pbh"><span>Återbetalt</span><b>${nf(paid, 1)} %</b></div>
        ${bar(paid, 'sage')}
        <div class="ss">${earned != null ? `${nf(earned, 0)} kr av ${inv != null ? nf(inv, 0) : '–'} kr` : ''}${paidDate && !['unknown', 'unavailable'].includes(paidDate.state) ? ` · betald ungefär ${new Date(paidDate.state).toLocaleDateString('sv-SE', { month: 'long', year: 'numeric' })}` : ''}</div>
      </div>
    </section>`;
  }

  const DRAWERS = {
    solar: { eyebrow: 'Sol / produktion', title: 'Solpaneler', wide: true, rich: solarRich, stats: () => [],
      charts: () => [
        { title: 'Produktion mot prognos', unit: 'kW', div: 1000, series: [[cfg.solar, 'Produktion', TC('gold')], [cfg.pv_predicted, 'Prognos', '#9fb4c8', 'dash']], peak: true },
        { title: 'Sträng 1 mot sträng 2', unit: 'kW', div: 1000, series: [[cfg.solar_1, 'Sträng 1', TC('orange')], [cfg.solar_2, 'Sträng 2', TC('sage')]] },
        [cfg.inverter_temp, 'Växelriktarens temperatur', '#c98f6a', 1, '°C'],
      ], extra: () => '<a class="btn primary-link" href="solceller.html">Öppna solcellssidan →</a>' },
    house: { eyebrow: 'Huset / förbrukning', title: 'Huset', stats: () => [
      ['Förbrukning', kw(num(cfg.load)), 'kW'], ['Idag', nf(num(cfg.load_today)), 'kWh'],
      ['Inne', nf(num(cfg.indoor)), '°C'], ['Varmvatten', nf(num(cfg.hot_water, 'temperature')), '°C']],
      ctl: () => phasesCtl(),
      charts: () => [[cfg.load, 'Förbrukning', TC('sage'), 1000, 'kW']].concat(cfg.phases && cfg.phases.current ? [{ title: 'Ström per fas', unit: 'A', div: 1,
        series: cfg.phases.current.map((e, i) => [e, 'L' + (i + 1), [TC('gold'), TC('sage'), TC('blue')][i]]) }] : []) },
    grid: { eyebrow: 'Elnät / import & export', title: 'Elnät', stats: () => [
      ['Nät nu', kw(num(cfg.grid)), num(cfg.grid) < 0 ? 'kW ut' : 'kW in'], ['Elpris', nf(num(cfg.price), 2), 'kr/kWh'],
      ['Köpt idag', nf(num(cfg.grid_in_today)), 'kWh'], ['Sålt idag', nf(num(cfg.grid_out_today)), 'kWh'],
      ['Elkostnad idag', nf(num(cfg.cost_today), 2), 'kr']],
      after: () => `<section class="sx">${consumersCtl()}</section>`,
      charts: () => [[cfg.grid, 'Nät (+ köp / − sälj)', TC('blue'), 1000, 'kW']] },
    heatpump: { eyebrow: 'Klimat / värmepump', title: 'Värmepump', ctl: ctlHeatpump, after: () => energySection(cfg.heatpump_energy, 'Elförbrukning'), stats: () => [
      ['Effekt', num(cfg.heatpump) == null ? '–' : Math.round(num(cfg.heatpump)).toLocaleString('sv-SE'), 'W'],
      ['Inne', nf(num(cfg.indoor)), '°C'], ['Utblås', nf(num(HPC.exhaust)), '°C'], ['Ute', nf(outdoorTemp()), '°C']],
      charts: () => [[cfg.heatpump, 'Effekt', TC('orange'), 1, 'W'], { title: 'Utblås mot inne', unit: '°C', div: 1, series: [[HPC.exhaust, 'Utblås', TC('orange')], [cfg.indoor, 'Inne', TC('sage')]] }],
      extra: () => '<a class="btn primary-link" href="varmepump.html">Öppna luftvärmepumpssidan →</a>' },
    garage: { eyebrow: 'Garage / laddning', title: 'Laddbox & EV6', stats: () => [
      ['Laddeffekt', kw(num(cfg.charger)), 'kW'], ['EV6', num(cfg.ev_soc) == null ? '–' : Math.round(num(cfg.ev_soc)), '%']],
      charts: () => [[cfg.charger, 'Laddeffekt', TC('sage'), 1000, 'kW'], [cfg.ev_soc, 'EV6 laddnivå', TC('blue'), 1, '%']],
      extra: () => '<a class="btn primary-link" href="laddbox.html">Öppna laddboxsidan →</a> <a class="btn primary-link" href="ev6.html">Öppna EV6-sidan →</a>' },
    hotwater: { eyebrow: 'Värme / varmvatten', title: 'Varmvattenberedare', ctl: ctlWater, after: () => energySection(cfg.hot_water_energy, 'Elförbrukning'), stats: () => {
      const s = st(cfg.hot_water);
      return [['Temperatur', nf(num(cfg.hot_water, 'temperature')), '°C'], ['Mål', nf(num(cfg.hot_water, 'target_temperature'), 0), '°C'],
        ['Status', s ? (HW[s.state] || s.state) : '–', ''], ['Effekt', num(cfg.hot_water_power) == null ? '–' : Math.round(num(cfg.hot_water_power)).toLocaleString('sv-SE'), 'W']];
    }, charts: () => cfg.hot_water_power ? [[cfg.hot_water_power, 'Effekt', TC('orange'), 1, 'W']] : [], extra: () => '<a class="btn primary-link" href="varmvatten.html">Öppna varmvattensidan →</a>' },
    // Laddbox och EV6 visar sina egna sidor i en bredare panel
    charger: { eyebrow: 'Garage / laddbox', title: 'Laddbox', frame: 'laddbox.html' },
    car: { eyebrow: 'Garage / bil', title: 'Kia EV6', frame: 'ev6.html' },
    // Batteriet har en egen sida (info + styrning) som visas i den breda panelen
    battery: { eyebrow: 'Förråd / hembatteri', title: 'Batteri', frame: 'batteri.html' },
    media: { eyebrow: 'Media / alla enheter', title: 'Media', rich: () => '', stats: () => [], charts: () => [], ctl: () => cfg.media && cfg.media.ma ? musicCtl() : mediaCtl(), after: () => cfg.media && cfg.media.ma ? mediaList() : '', open: () => { if (cfg.media && cfg.media.ma) { mus.tab = 'radio'; mus.sel = null; musRender(); musLoad(); } } },
    access: { eyebrow: 'Säkerhet / lås och portar', title: 'Lås och garageportar', rich: () => '', stats: () => [], charts: () => [], ctl: accessCtl },
    vacuum: { eyebrow: 'Städning / robotdammsugare', title: 'Robotdammsugaren', wide: true, rich: () => '', stats: () => [], charts: () => [], ctl: vacuumCtl, after: vacuumAfter,
      extra: () => cfg.vacuum && cfg.vacuum.map ? '<div class="sx vmap"><div class="eyebrow">Karta</div><div class="vmapbox"><img id="vmapimg" alt="Dammsugarens karta"><span class="camwait">Hämtar karta …</span></div></div>' : '',
      open: vacMapStart, close: camStop },
    weather: { eyebrow: 'Ute / väder', title: 'Vädret', wide: true, stats: () => [], rich: weatherRich, charts: () => [], open: wxLoad },
    cameras: { eyebrow: 'Säkerhet / kameror', title: 'Kameror', wide: true, cls: 'cams', rich: () => '', stats: () => [], charts: () => [], extra: camGrid, open: camStart, close: camStop },
    info: { eyebrow: 'Huset / säkerhet och luft', title: 'Hus', wide: true, rich: () => '', stats: () => [], charts: () => [], ctl: infoCtl },
    lights: { eyebrow: 'Styrning / belysning', title: 'Lampor', wide: true, rich: () => '', stats: () => [], charts: () => [], ctl: lightsCtl },
    kamin: { eyebrow: 'Vardagsrum / kamin', title: 'Kaminen', stats: () => [], rich: kaminRich, ctl: stoveCtl, charts: () => cfg.stove ? [[cfg.stove.temp, 'Temperatur vid utblåset', TC('orange'), 1, '°C']] : [] },
    temp1: { eyebrow: 'Temperatur / historik', title: 'Temperatur', stats: t1Stats, ctl: t1Ctl,
      charts: () => T1.temp ? [{ title: 'Temperatur', unit: '°C', div: 1, hours: T1.hours, series: [[T1.temp, T1.name, TC('orange')]] }]
        .concat(T1.hum ? [{ title: 'Luftfuktighet', unit: '%', div: 1, hours: T1.hours, series: [[T1.hum, 'Fukt', TC('blue')]] }] : []) : [] },
    temps: { eyebrow: 'Inomhus och byggnader', title: 'Temperaturer', wide: true, rich: () => '', stats: () => [], ctl: tempsCtl,
      charts: () => { const cols = ['orange', 'blue', 'sage', 'gold', 'red', 'text']; return (cfg.temp_pins || []).length ? [{ title: 'Utvalda rum', unit: '°C', div: 1, series: cfg.temp_pins.map((m, i) => [m.temp, m.name, TC(cols[i % cols.length])]) }] : []; } },
    radiators: { eyebrow: 'Värme / element', title: 'Element och golvvärme', wide: true, rich: () => '', stats: () => [], charts: () => [], ctl: radsCtl, extra: () => '<a class="btn primary-link" href="element.html">Öppna elementsidan →</a>' },
    alarm: { eyebrow: 'Säkerhet / larm', title: 'Larm', rich: () => '', stats: () => [], charts: () => [], ctl: alarmCtl },
    chores: { eyebrow: 'Barnen / sysslor', title: 'Poäng', wide: true, rich: () => '', stats: () => [], charts: () => [], ctl: choresCtl },
    money: { eyebrow: 'Idag', title: 'Kostnad och energi', stats: () => {
      const m = moneyCalc();
      return [['Faktisk kostnad', kr(num(cfg.cost_today)), 'kr'], ['Prognos hela dagen', m.fc ? kr(m.fc.total, 0) : '–', 'kr'], ['Sparat med solel', kr(m.savedToday), 'kr'],
        ['Förbrukat', nf(num(cfg.load_today)), 'kWh'], ['Sol', nf(num(cfg.pv_today)), 'kWh'], ['Egen sol använd', nf(m.self), 'kWh'],
        ['Köpt', nf(num(cfg.grid_in_today)), 'kWh'], ['Sålt', nf(num(cfg.grid_out_today)), 'kWh']];
    }, extra: () => `<div class="dmoney">${detailPage()}</div>`, charts: () => [[cfg.grid, 'Nät (+ köp / − sälj)', TC('blue'), 1000, 'kW']], after: () => `<section class="sx">${devTodayHtml()}</section>` },
    ftx: { eyebrow: 'Ventilation / FTX', title: 'FTX-aggregatet', ctl: ctlFtx, stats: () => [
      ['Tilluft', nf(num(FX.supply)), '°C'], ['Frånluft', nf(num(FX.extract)), '°C'], ['Ute', nf(num(FX.outdoor)), '°C'],
      ['Verkningsgrad', nf(num(FX.efficiency), 0), '%'], ['Fläktnivå', num(FX.fan_level) == null ? '–' : Math.round(num(FX.fan_level)), ''], ['Effekt', num(FX.power) == null ? '–' : Math.round(num(FX.power)), 'W']],
      charts: () => [{ title: 'Tilluft mot frånluft och ute', unit: '°C', div: 1, series: [[FX.supply, 'Tilluft', TC('orange')], [FX.extract, 'Frånluft', TC('gold')], [FX.outdoor, 'Ute', TC('blue')]] }],
      extra: () => '<a class="btn primary-link" href="ftx.html">Öppna FTX-sidan →</a>' },
    veranda: { eyebrow: 'Uterummet', title: 'Uterummet', stats: () => [['Ute', nf(outdoorTemp()), '°C']], charts: () => [],
      note: 'Här finns inga sensorer kopplade ännu. Säg till vilka entiteter som hör till uterummet.' },
    price: { eyebrow: 'Elpris / idag och imorgon', title: 'Elpris', wide: true, rich: priceRich, stats: () => [], charts: () => [] },
  };
  let drawerOpen = null;
  // ---------- Styrning i detaljpanelen (värmepump, FTX, varmvatten) ----------
  // Servern släpper bara igenom entiteter och värden som står i config; här byggs bara knapparna.
  let lastCtl = ''; let lastAfter = ''; let lastRich = null;
  // ---------- Lampor och barnens poäng (menyn längst ner i kiosken) ----------
  const BULB = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"/></svg>';
  let armed = null; // två tryck för "Släck alla" och sysslor: första trycket väljer, andra skickar
  const isArmed = k => armed && armed.k === k && Date.now() - armed.t < 4000;
  function arm(k) { armed = { k, t: Date.now() }; renderDrawerStats(); setTimeout(() => { if (armed && armed.k === k && Date.now() - armed.t >= 4000) { armed = null; renderDrawerStats(); } }, 4100); }
  const ago = iso => { if (!iso) return ''; const m = Math.floor((Date.now() - Date.parse(iso)) / 60000); return m < 1 ? 'nyss' : m < 60 ? m + ' min' : m < 1440 ? Math.floor(m / 60) + ' h' : Math.floor(m / 1440) + ' d'; };
  const pill = (txt, cls) => `<span class="ipill ${cls || ''}">${esc(txt)}</span>`;
  // Fasbelastning i Huset-panelen
  function phasesCtl() {
    const P = cfg.phases; if (!P || !P.current) return '';
    const fuse = P.fuse || 20;
    const rows = P.current.map((e, i) => {
      const a = num(e), w = P.power && num(P.power[i]), v = P.voltage && num(P.voltage[i]);
      const pct = a == null ? 0 : Math.min(100, a / fuse * 100), cls = pct >= 90 ? 'hi' : pct >= 70 ? 'mid' : '';
      return `<div class="prow ${cls}"><span class="pl">L${i + 1}</span><div class="pbar"><i style="width:${pct}%"></i></div><b>${a == null ? '–' : nf(a, 1)}<small> A</small></b><span class="px">${w == null ? '' : nf(w / 1000, 2) + ' kW'}${v == null ? '' : ' · ' + nf(v, 0) + ' V'}</span></div>`;
    }).join('');
    return `<div class="eyebrow">Belastning per fas · säkring ${fuse} A</div><div class="phases">${rows}</div>`;
  }
  // Lås och garageportar
  const COVER_L = { closed: 'Stängd', open: 'Öppen', opening: 'Öppnar …', closing: 'Stänger …', unavailable: 'Ej nåbar', unknown: 'Okänt' };
  function accessCtl() {
    const D = cfg.door; if (!D || !D.items) return '';
    return `<div class="acc">${D.items.map(it => {
      const s = st(it.entity), state = s ? s.state : 'unavailable', isCover = it.entity.startsWith('cover.');
      let label, cls, btn = '', key;
      if (isCover) {
        label = COVER_L[state] || state; cls = state === 'closed' ? 'ok' : state === 'open' ? 'warn' : state === 'opening' || state === 'closing' ? 'mid' : 'off';
        const cmd = state === 'opening' || state === 'closing' ? 'stop' : state === 'open' ? 'close' : state === 'closed' ? 'open' : null;
        key = 'cov:' + it.entity + ':' + cmd;
        if (cmd) btn = `<button class="abtn${isArmed(key) ? ' armed' : ''}" data-cover="${esc(it.entity)}" data-cmd="${cmd}">${isArmed(key) ? 'Tryck igen' : { open: 'Öppna', close: 'Stäng', stop: 'Stoppa' }[cmd]}</button>`;
      } else {
        label = LOCK_L[state] || state; cls = state === 'locked' ? 'ok' : state === 'unlocked' || state === 'open' || state === 'jammed' ? 'warn' : state === 'unavailable' || state === 'unknown' ? 'off' : 'mid';
        const cmd = state === 'locked' ? (D.allow_unlock ? 'unlock' : null) : state === 'unlocked' || state === 'open' || state === 'jammed' ? 'lock' : null;
        key = 'lock:' + it.entity + ':' + cmd;
        if (cmd) btn = `<button class="abtn${isArmed(key) ? ' armed' : ''}" data-lockc="${esc(it.entity)}" data-cmd="${cmd}">${isArmed(key) ? 'Tryck igen' : cmd === 'lock' ? 'Lås' : 'Lås upp'}</button>`;
      }
      const icon = isCover ? '<svg viewBox="0 0 24 24"><path d="M3 21V9l9-5 9 5v12M7 21v-8h10v8M7 16h10"/></svg>' : (state === 'locked' ? LOCK_SVG.locked : LOCK_SVG.unlocked);
      return `<div class="arow ${cls}"><span class="aic">${icon}</span><div class="atx"><b>${esc(it.name)}</b><small>${esc(label)}${it.sub ? ' · ' + esc(it.sub) : ''}${s && s.last_updated ? ' · ' + ago(s.last_updated) : ''}</small></div>${btn}</div>`;
    }).join('')}</div><p class="dnote">Alla knappar kräver två tryck.</p>`;
  }
  // Robotdammsugaren
  const VAC_L = { docked: 'I dockan', cleaning: 'Städar', returning: 'Åker hem', idle: 'Väntar', paused: 'Pausad', error: 'Fel', unavailable: 'Ej nåbar' };
  const VFAN = { silent: 'Tyst', standard: 'Standard', strong: 'Stark', turbo: 'Turbo' };
  const VOPT = { off: 'Av', routine_cleaning: 'Rutin', deep_cleaning: 'Djup', deep: 'Djup', daily: 'Daglig', water_saving: 'Spara vatten', standard: 'Standard', high_frequency: 'Ofta', low_frequency: 'Sällan' };
  const VSTA = { idle: 'Vilar', charging: 'Laddar', charging_completed: 'Fulladdad', not_charging: 'Laddar inte', return_to_charge: 'På väg hem', active: 'Pågår', emptying: 'Tömmer', washing: 'Tvättar', drying: 'Torkar', paused: 'Pausad',
    no_warning: 'OK', installed: 'Monterade', not_installed: 'Ej monterade', available: 'OK', not_available: 'Ej tillgänglig', completed: 'Klar', cleaning: 'Städar', drainage: 'Tömmer vatten' };
  const VHIST = { 'Room cleaning': 'Rumsstädning', 'Cleaning': 'Hela huset', 'Spot cleaning': 'Punktstädning', 'Zone cleaning': 'Zonstädning' };
  const VINT = { 'Brush entangled by object': 'borsten fastnade i något', 'Robot is stuck': 'fastnade', 'Low battery': 'lågt batteri', 'Wheel stuck': 'hjulet fastnade', 'Water tank empty': 'vattentanken tom', 'Dust bin full': 'dammbehållaren full' };
  const vlabel = v => VSTA[v] || String(v).replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
  const vok = s => s && !['unknown', 'unavailable', ''].includes(s.state);
  const vhm = m => m == null ? '–' : m < 60 ? Math.round(m) + ' min' : Math.floor(m / 60) + ' h ' + String(Math.round(m % 60)).padStart(2, '0') + ' min';
  function vacHist() {
    const V = cfg.vacuum, h = V.history && st(V.history); if (!h || !h.attributes) return [];
    return Object.entries(h.attributes).filter(([, v]) => v && typeof v === 'object' && v.timestamp).map(([, v]) => v).sort((a, b) => b.timestamp - a.timestamp);
  }
  function vacuumCtl() {
    const V = cfg.vacuum; if (!V) return '';
    const s = st(V.entity), state = s ? s.state : 'unavailable', bat = num(V.battery), ctl = !!V.controls;
    const on = V.rooms.filter(r => (st(r.entity) || {}).state === 'on');
    const busy = ['cleaning', 'paused', 'returning'].includes(state);
    const extra = [];
    const err = st(V.error); if (err && !['no_error', 'unknown', 'unavailable'].includes(err.state)) extra.push('Fel: ' + err.state.replace(/_/g, ' '));
    const head = `<div class="vhead ${state}"><div><b>${esc(VAC_L[state] || state)}</b><small>${bat != null ? 'Batteri ' + nf(bat, 0) + ' %' : ''}${extra.length ? ' · ' + esc(extra.join(' · ')) : ''}</small></div>
      <div class="vcmds">${state === 'cleaning' ? '<button class="abtn" data-vaccmd="pause">Pausa</button>' : ''}${['cleaning', 'paused', 'idle', 'error'].includes(state) ? '<button class="abtn" data-vaccmd="return_to_base">Åk hem</button>' : ''}${ctl && s && state !== 'unavailable' ? '<button class="abtn" data-vaccmd="locate">Hitta</button>' : ''}</div></div>`;
    // pågående eller senaste städning
    let run = '';
    if (busy) {
      const room = st(V.room_now), prog = num(V.progress), t = num(V.time), ar = num(V.area);
      run = `<div class="vlive"><div><span>Tid</span><b>${t != null ? vhm(t) : '–'}</b></div><div><span>Yta</span><b>${ar != null ? nf(ar, 0) + ' m²' : '–'}</b></div>
        <div><span>Klart</span><b>${prog != null ? nf(prog, 0) + ' %' : '–'}</b></div><div><span>Rum nu</span><b>${vok(room) ? esc(room.state) : '–'}</b></div></div>
        ${prog != null ? `<div class="vprog"><i style="width:${Math.max(0, Math.min(100, prog))}%"></i></div>` : ''}`;
    } else {
      const last = vacHist()[0];
      if (last) {
        const d = new Date(last.timestamp * 1000);
        run = `<div class="vlast"><span>Senaste städning</span><b>${d.toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' })} ${d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })}</b>
          <small>${esc(VHIST[last.status] || last.status || '')} · ${esc(last.cleaning_time || '')} · ${esc(last.cleaned_area || '')}${last.completed === false ? ' · <em>avbruten</em>' : ''}</small></div>`;
      }
    }
    const rooms = `<div class="eyebrow">Välj rum · ${on.length ? on.length + ' valda' : 'inga valda'}</div><div class="vrooms">${V.rooms.map(r => {
      const rs = st(r.entity), o = rs && rs.state === 'on';
      return `<button class="vroom ${o ? 'on' : ''}" data-room="${esc(r.entity)}" data-on="${o}" ${rs ? '' : 'disabled'}>${esc(r.name)}</button>`;
    }).join('')}</div>`;
    const go = `<div class="vgo">${V.modes.map(m => { const k = 'vac:' + m.script; return `<button class="vstart${isArmed(k) ? ' armed' : ''}" data-vacgo="${esc(m.script)}" ${on.length ? '' : 'disabled'}>${isArmed(k) ? 'Tryck igen för att starta' : esc(m.name)}</button>`; }).join('')}</div>`;
    const startNote = `<p class="dnote">${on.length ? 'Starta kräver två tryck.' : 'Välj minst ett rum först.'}</p>`;
    // inställningar: sugkraft, val och brytare
    let set = '';
    if (ctl && s) {
      const fl = (s.attributes && s.attributes.fan_speed_list) || [], fs = s.attributes && s.attributes.fan_speed;
      const cg = (V.settings || []).find(x => /cleangenius/.test(x.entity)), cgOn = cg && vok(st(cg.entity)) && st(cg.entity).state !== 'off';
      const rows = [];
      if (V.fan && fl.length) rows.push(`<div class="kfrow"><span>Sugkraft${cgOn ? ' <em class="vhint">(CleanGenius styr när den är på)</em>' : ''}</span><div class="kfseg">${fl.map(f => `<button class="${f === fs ? 'sel' : ''}" data-vf="${esc(f)}">${esc(VFAN[f] || f)}</button>`).join('')}</div></div>`);
      const sw = [];
      for (const x of V.settings || []) {
        const xs = st(x.entity); if (!vok(xs)) continue;
        if (x.entity.startsWith('select.')) {
          const opts = (xs.attributes && xs.attributes.options) || []; if (!opts.length) continue;
          rows.push(`<div class="kfrow"><span>${esc(x.name)}</span><div class="kfseg">${opts.map(o => `<button class="${o === xs.state ? 'sel' : ''}" data-vsel="${esc(x.entity)}" data-v="${esc(o)}">${esc(VOPT[o] || o)}</button>`).join('')}</div></div>`);
        } else sw.push(`<button class="vsw ${xs.state === 'on' ? 'on' : ''}" data-vsw="${esc(x.entity)}" data-on="${xs.state === 'on'}"><i></i>${esc(x.name)}</button>`);
      }
      if (rows.length || sw.length) set = `<div class="vsec"><div class="eyebrow">Inställningar</div>${rows.join('')}${sw.length ? `<div class="vsws">${sw.join('')}</div>` : ''}</div>`;
    }
    // basstationen
    let sta = '';
    const chips = (V.station || []).map(x => { const xs = st(x.entity); if (!vok(xs)) return ''; const u = xs.attributes && xs.attributes.unit_of_measurement;
      const bad = /warning|not_installed|not_available/.test(xs.state) && xs.state !== 'no_warning';
      return `<div class="vchip${bad ? ' bad' : ''}"><span>${esc(x.name)}</span><b>${u ? esc(nf(Number(xs.state), 0) + ' ' + u) : esc(vlabel(xs.state))}</b></div>`; }).join('');
    const acts = ctl ? (V.station_actions || []).map(x => { const xs = st(x.entity), k = 'vbtn:' + x.entity; if (!xs || xs.state === 'unavailable') return '';
      return `<button class="abtn${isArmed(k) ? ' armed' : ''}" data-vbtn="${esc(x.entity)}">${isArmed(k) ? 'Tryck igen' : esc(x.name)}</button>`; }).join('') : '';
    if (chips || acts) sta = `<div class="vsec"><div class="eyebrow">Basstationen</div>${chips ? `<div class="vchips">${chips}</div>` : ''}${acts ? `<div class="vacts">${acts}</div>` : ''}</div>`;
    return head + run + rooms + go + startNote + set + sta;
  }
  function vacuumAfter() {
    const V = cfg.vacuum; if (!V) return '';
    const parts = [];
    const mt = (V.maintenance || []).map(m => {
      const l = num(m.left); if (l == null) return '';
      const ts = st(m.time), u = ts && ts.attributes && ts.attributes.unit_of_measurement, tv = ts ? Number(ts.state) : NaN;
      const left = Number.isFinite(tv) ? (u === 'h' ? (tv >= 48 ? Math.round(tv / 24) + ' d kvar' : tv + ' h kvar') : u === 'd' ? tv + ' d kvar' : tv + ' ' + (u || '')) : '';
      const cls = l < 10 ? 'bad' : l < 25 ? 'warn' : '';
      return `<div class="vmt ${cls}"><span>${esc(m.name)}</span><div class="vbar"><i style="width:${Math.max(2, Math.min(100, l))}%"></i></div><b>${nf(l, 0)} %</b><small>${esc(left)}</small></div>`;
    }).join('');
    if (mt) parts.push(`<section class="sx"><div class="eyebrow">Underhåll</div><div class="vmts">${mt}</div></section>`);
    const h = vacHist().slice(0, 6);
    if (h.length) parts.push(`<section class="sx"><div class="eyebrow">Senaste städningar</div><div class="vhist">${h.map(r => { const d = new Date(r.timestamp * 1000);
      return `<div class="vh${r.completed === false ? ' bad' : ''}"><span>${d.toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' })} ${d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' })}</span>
        <span>${esc(VHIST[r.status] || r.status || '')}${r.cleanup_method === 'Cleangenius' ? ' · CleanGenius' : ''}</span><b>${esc(r.cleaning_time || '')}</b><b>${esc(r.cleaned_area || '')}</b>
        ${r.completed === false ? `<small>Avbruten${r.interrupt_reason ? ': ' + esc(VINT[r.interrupt_reason] || r.interrupt_reason) : ''}</small>` : ''}</div>`; }).join('')}</div></section>`);
    const T = V.totals;
    if (T) { const c = num(T.count), a = num(T.area), t = num(T.time);
      if (c != null || a != null) parts.push(`<section class="sx"><div class="eyebrow">Totalt sedan start</div><div class="vlive"><div><span>Städningar</span><b>${c != null ? nf(c, 0) : '–'}</b></div><div><span>Yta</span><b>${a != null ? nf(a, 0) + ' m²' : '–'}</b></div><div><span>Tid</span><b>${t != null ? nf(t / 60, 0) + ' h' : '–'}</b></div><div><span>Snitt per gång</span><b>${c ? nf(a / c, 0) + ' m²' : '–'}</b></div></div></section>`); }
    return parts.join('');
  }
  // ---------- Vädret: SMHI nu + prognos per timme och dag, Netatmos regnmätare ----------
  const WXF = { at: 0, data: null, err: '', rain: null, rainAt: 0 };
  async function wxLoad() {
    const now = Date.now();
    if (!WXF.data || now - WXF.at > 10 * 60000) {
      try { const r = await fetch('api/weather', { cache: 'no-store' }); if (!r.ok) throw new Error((await r.json()).error || r.status); WXF.data = await r.json(); WXF.at = now; WXF.err = ''; }
      catch (e) { WXF.err = e.message; }
    }
    if (cfg.rain && (!WXF.rain || now - WXF.rainAt > 30 * 60000)) {
      try { const r = await fetch(`api/daily?entity=${encodeURIComponent(cfg.rain.today)}&days=14&stat=max`, { cache: 'no-store' }); if (r.ok) { WXF.rain = (await r.json()).points || []; WXF.rainAt = now; } } catch { }
    }
    if (drawerOpen === 'weather') renderDrawerStats();
  }
  const COMPASS = ['N', 'NO', 'O', 'SO', 'S', 'SV', 'V', 'NV'];
  const compass = b => b == null || !Number.isFinite(+b) ? '' : COMPASS[Math.round(((+b % 360) + 360) % 360 / 45) % 8];
  const ms = kmh => kmh == null || !Number.isFinite(+kmh) ? null : kmh / 3.6;
  const windArrow = b => b == null ? '' : `<svg class="wxarrow" viewBox="0 0 24 24" style="transform:rotate(${(+b + 180) % 360}deg)" aria-hidden="true"><path d="M12 3v16M6 13l6 6 6-6"/></svg>`;
  function weatherRich() {
    const s = st(cfg.outdoor), a = (s && s.attributes) || {}, sun = st(cfg.sun), R = cfg.rain;
    const cond = s ? s.state : '';
    const t = outdoorTemp(), w = ms(a.wind_speed), g = ms(a.wind_gust_speed);
    const cell = (k, v, u = '') => `<div class="sc"><span>${esc(k)}</span><b>${v}${u ? `<small>${esc(u)}</small>` : ''}</b></div>`;
    let h = `<section class="sx wxhero"><div class="wxnow">${wxIcon(cond, 'wxbig')}<div><div class="sbig">${nf(t)}<small>°C</small></div><div class="ss">${esc(WX[cond] || cond || 'okänt')}${a.thunder_probability ? ` · åska ${Math.round(a.thunder_probability)} %` : ''}</div></div></div>
      <div class="sgrid4">${cell('Vind', `${windArrow(a.wind_bearing)}${w != null ? nf(w) : '–'}`, 'm/s ' + compass(a.wind_bearing))}${cell('Byar', g != null ? nf(g) : '–', 'm/s')}${cell('Luftfuktighet', a.humidity != null ? Math.round(a.humidity) : '–', '%')}${cell('Lufttryck', a.pressure != null ? Math.round(a.pressure) : '–', 'hPa')}
      ${cell('Molnighet', a.cloud_coverage != null ? Math.round(a.cloud_coverage) : '–', '%')}${cell('Sikt', a.visibility != null ? nf(a.visibility, 0) : '–', 'km')}${cell('Sol upp', sun ? time(sun.attributes.next_rising) : '–')}${cell('Sol ned', sun ? time(sun.attributes.next_setting) : '–')}</div></section>`;
    // regnmätaren
    if (R) {
      const today = num(R.today), hour = num(R.hour), nowr = num(R.now), bat = num(R.battery);
      const raining = (nowr || 0) > 0 || (hour || 0) > 0;
      const pts = (WXF.rain || []).map(([t0, v]) => [new Date(t0), Math.max(0, Number(v) || 0)]);
      // dagens stapel är det levande värdet
      if (pts.length && today != null) { const last = pts[pts.length - 1][0]; if (last.toDateString() === new Date().toDateString()) pts[pts.length - 1][1] = today; else pts.push([new Date(), today]); }
      const mx = Math.max(1, ...pts.map(p => p[1])), sum = pts.reduce((x, p) => x + p[1], 0), wet = pts.filter(p => p[1] >= 0.2).length;
      const bars = pts.length ? `<div class="ebars wxrbars">${pts.map(([d, v]) => `<div class="ebar" title="${d.toLocaleDateString('sv-SE', { weekday: 'short', day: 'numeric', month: 'short' })}: ${nf(v)} mm"><i style="height:${Math.max(v > 0 ? 4 : 1, v / mx * 100)}%"></i><span>${'SMTOTFL'[d.getDay()]}</span></div>`).join('')}</div>
        <div class="ss">${pts.length} dagar: ${nf(sum)} mm, regn ${wet} av dem.</div>` : '';
      h += `<section class="sx"><div class="sh">Regnmätaren</div><div class="sgrid3">${cell('Idag', today != null ? nf(today) : '–', 'mm')}${cell('Senaste timmen', hour != null ? nf(hour, 1) : '–', 'mm')}${cell('Just nu', raining ? 'Regnar' : 'Uppehåll')}</div>${bars}
        ${bat != null && bat < 25 ? `<div class="ss" style="color:var(--orange)">Regnmätarens batteri ${Math.round(bat)} %</div>` : ''}</section>`;
    }
    // prognos
    const F = WXF.data;
    if (!F) h += `<section class="sx"><div class="sh">Prognos</div><div class="ss">${WXF.err ? 'Kunde inte hämta prognosen (' + esc(WXF.err) + ').' : 'Hämtar prognos …'}</div></section>`;
    else {
      const now = Date.now(), hrs = (F.hourly || []).filter(x => Date.parse(x.t) > now - 3600000).slice(0, 24);
      if (hrs.length) {
        const tmin = Math.min(...hrs.map(x => x.temp)), tmax = Math.max(...hrs.map(x => x.temp)), rmax = Math.max(0.5, ...hrs.map(x => x.rain || 0));
        h += `<section class="sx"><div class="sh">Närmaste dygnet</div><div class="wxhours" data-keepscroll="wxh">${hrs.map(x => { const d = new Date(x.t), tp = tmax > tmin ? (x.temp - tmin) / (tmax - tmin) : .5;
          return `<div class="wxh"><span>${String(d.getHours()).padStart(2, '0')}</span>${wxIcon(x.cond, 'wxhi')}<b style="margin-top:${Math.round((1 - tp) * 14)}px">${Math.round(x.temp)}°</b>
            <div class="wxr" title="${nf(x.rain || 0)} mm"><i style="height:${(x.rain || 0) / rmax * 100}%"></i></div><small>${x.rain ? nf(x.rain) : ''}</small><em>${x.wind != null ? Math.round(ms(x.wind)) : ''}${x.gust != null && ms(x.gust) >= 10 ? `<sup>${Math.round(ms(x.gust))}</sup>` : ''}</em></div>`; }).join('')}</div>
          <div class="ss">Temperatur, nederbörd (mm) och vind (m/s, byar upphöjt när de är minst 10 m/s).</div></section>`;
      }
      const days = (F.daily || []).slice(0, 10);
      if (days.length) {
        const lo = Math.min(...days.map(x => x.lo != null ? x.lo : x.temp)), hi = Math.max(...days.map(x => x.temp)), span = Math.max(1, hi - lo);
        h += `<section class="sx"><div class="sh">Kommande dagar</div><div class="wxdays">${days.map((x, i) => { const d = new Date(x.t), l = x.lo != null ? x.lo : x.temp;
          const name = i === 0 && d.toDateString() === new Date().toDateString() ? 'Idag' : d.toLocaleDateString('sv-SE', { weekday: 'short' }).replace('.', '') + ' ' + d.getDate();
          return `<div class="wxd"><span class="wxdn">${esc(name)}</span>${wxIcon(x.cond, 'wxhi')}<span class="wxdl">${Math.round(l)}°</span><div class="wxdbar"><i style="left:${(l - lo) / span * 100}%;width:${Math.max(4, (x.temp - l) / span * 100)}%"></i></div><b>${Math.round(x.temp)}°</b>
            <span class="wxdr">${x.rain ? nf(x.rain) + ' mm' : ''}</span><span class="wxdw">${x.wind != null ? Math.round(ms(x.wind)) + ' m/s' : ''}</span></div>`; }).join('')}</div>
          <div class="ss">SMHI via Home Assistant, uppdateras var 10:e minut.</div></section>`;
      }
    }
    return h;
  }
  // ---------- Kameror och dammsugarens karta: stillbilder som bara hämtas när panelen är öppen ----------
  const CAMV = { gen: 0, ctrl: null, focus: null };
  const camWait = ms => new Promise(r => setTimeout(r, ms));
  async function camFetch(img, ent, w) {
    const box = img.closest('.camtile,.vmapbox,.camfocus');
    try {
      const r = await fetch(`api/camera?entity=${encodeURIComponent(ent)}&w=${w}`, { cache: 'no-store', signal: CAMV.ctrl && CAMV.ctrl.signal });
      if (!r.ok) throw new Error(r.status);
      const u = URL.createObjectURL(await r.blob()), old = img.dataset.u;
      await new Promise(res => { img.onload = img.onerror = res; img.src = u; });
      img.dataset.u = u; if (old) URL.revokeObjectURL(old);
      if (box) { box.classList.remove('err'); box.classList.add('ok'); box.dataset.at = Date.now(); }
      return true;
    } catch (e) { if (e.name !== 'AbortError' && box) box.classList.add('err'); return false; }
  }
  function camStop() {
    CAMV.gen++; if (CAMV.ctrl) CAMV.ctrl.abort(); CAMV.ctrl = null; CAMV.focus = null; CAMV.live = false; CAMV.flive = false;
    document.querySelectorAll('#drawer img[data-live]').forEach(i => { delete i.dataset.live; i.onload = i.onerror = null; i.removeAttribute('src'); }); // stänger liveströmmar direkt
    // bilderna släpps när panelen har stängts, så att de inte ligger kvar i minnet
    setTimeout(() => { if (drawerOpen === 'cameras' || drawerOpen === 'vacuum') return; document.querySelectorAll('#drawer img[data-u]').forEach(i => { URL.revokeObjectURL(i.dataset.u); i.removeAttribute('src'); delete i.dataset.u; }); }, 400);
  }
  async function vacMapStart() {
    camStop(); const gen = ++CAMV.gen; CAMV.ctrl = new AbortController();
    while (gen === CAMV.gen) {
      const img = $('vmapimg'); if (!img) return;
      if (!document.hidden) await camFetch(img, cfg.vacuum.map, 960);
      const s = st(cfg.vacuum.entity), busy = s && ['cleaning', 'returning', 'paused'].includes(s.state);
      await camWait(busy ? 5000 : 60000);
    }
  }
  function camGrid() {
    const C = cfg.cameras; if (!C || !(C.list || []).length) return '<p class="dnote">Inga kameror i config.</p>';
    return `<div class="camwrap"><div id="camgridwrap"><div class="cambar"><div class="kfseg" id="camlive"><button class="sel" data-camlive="0">Stillbilder</button><button data-camlive="1">Live alla</button></div><small id="camhint">Uppdateras var ${C.refresh_seconds || 10}:e sekund</small>${/^https?:\/\//.test(C.frigate_url || '') ? `<a class="abtn camfrigate" href="${esc(C.frigate_url)}" target="_blank" rel="noopener noreferrer">Öppna Frigate ↗</a>` : ''}</div>
      <div class="camgrid" id="camgrid">${C.list.map((c, i) => `<button class="camtile" data-cam="${i}"><img alt="${esc(c.name)}"><span class="camwait">Hämtar …</span><span class="camname">${esc(c.name)}</span><span class="camage"></span></button>`).join('')}</div></div>
      <div class="camfocus" id="camfocus" hidden><div class="camfbar"><button class="abtn" data-camback>← Alla kameror</button><b id="camfname"></b><span><button class="abtn camlivebtn" data-camflive>Live</button><button class="abtn" data-camnav="-1" aria-label="Föregående">‹</button><button class="abtn" data-camnav="1" aria-label="Nästa">›</button></span></div>
      <div class="camfimg"><img id="camfimg" alt=""><span class="camwait">Hämtar …</span></div></div></div>
      <p class="dnote">Tryck på en kamera för att se den stor. Live i storbilden är rörlig bild från Home Assistant. Live alla visar en ny bild ungefär varje sekund för kamerorna som syns. Inget hämtas när panelen är stängd.</p>`;
  }
  // livebild: <img> med MJPEG-ström via servern; src tas bort för att stänga strömmen
  function liveOn(img, ent) {
    if (img.dataset.live === ent) return;
    const box = img.closest('.camtile,.camfocus'), failed = Number(img.dataset.failed || 0);
    if (Date.now() - failed < 15000) return;
    if (img.dataset.u) { URL.revokeObjectURL(img.dataset.u); delete img.dataset.u; }
    img.dataset.live = ent;
    img.onload = () => { if (box) { box.classList.add('ok'); box.classList.remove('err'); } };
    img.onerror = () => { if (img.dataset.live !== ent) return; img.dataset.failed = Date.now(); liveOff(img); if (box) box.classList.add('err'); };
    img.src = `api/camera_stream?entity=${encodeURIComponent(ent)}&n=${Date.now()}`;
  }
  function liveOff(img) { if (!img || !img.dataset.live) return; delete img.dataset.live; img.onload = img.onerror = null; img.removeAttribute('src'); const b = img.closest('.camtile,.camfocus'); if (b) { b.classList.remove('ok'); delete b.dataset.at; } }
  const liveAllOff = () => document.querySelectorAll('#drawer img[data-live]').forEach(liveOff);
  async function camStart() {
    camStop(); const gen = ++CAMV.gen; CAMV.ctrl = new AbortController(); CAMV.live = false; CAMV.flive = false;
    const C = cfg.cameras; if (!C) return;
    const grid = $('camgrid'); if (!grid) return;
    const vis = t => { const r = t.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.width > 0; };
    const tiles = () => [...grid.querySelectorAll('.camtile')];
    const ent = t => C.list[+t.dataset.cam].entity;
    const load = async list => { for (let k = 0; k < list.length && gen === CAMV.gen && CAMV.focus == null && !CAMV.live; k += 2)
      await Promise.all(list.slice(k, k + 2).map(t => camFetch(t.querySelector('img'), ent(t), 640))); };
    await camWait(350); // vänta tills panelen har glidit in
    const every = (C.refresh_seconds || 10) * 1000, fast = (C.focus_seconds || 1) * 1000;
    while (gen === CAMV.gen) {
      if (document.hidden) { liveAllOff(); await camWait(1000); continue; }
      if (CAMV.focus != null) {
        tiles().forEach(t => liveOff(t.querySelector('img')));
        const c = C.list[CAMV.focus], img = $('camfimg');
        if (CAMV.flive) { if (c && img) liveOn(img, c.entity); await camWait(800); continue; }
        liveOff(img);
        const t0 = Date.now();
        if (c && img) await camFetch(img, c.entity, 1280);
        await camWait(Math.max(150, fast - (Date.now() - t0)));
        continue;
      }
      liveOff($('camfimg'));
      if (CAMV.live) {
        // "live alla": nya bilder hela tiden, tre åt gången. Riktiga liveströmmar för alla skulle ta slut på
        // webbläsarens sex anslutningar per server och låsa resten av sidan, så bara storbilden får en ström.
        const t0 = Date.now(), list = tiles().filter(vis);
        for (let k = 0; k < list.length && gen === CAMV.gen && CAMV.focus == null && CAMV.live; k += 3)
          await Promise.all(list.slice(k, k + 3).map(t => camFetch(t.querySelector('img'), ent(t), 640)));
        camAges(); await camWait(Math.max(300, 1000 - (Date.now() - t0))); continue;
      }
      // bara de kameror som syns hämtas, två i taget
      const t0 = Date.now();
      await load(tiles().filter(vis));
      camAges();
      for (let w = 0; w < every - (Date.now() - t0) && gen === CAMV.gen && CAMV.focus == null && !CAMV.live; w += 500) {
        await camWait(500); camAges();
        const fresh = tiles().filter(t => vis(t) && !t.dataset.at && !t.classList.contains('err')); // nyss inscrollade
        if (fresh.length) await load(fresh);
      }
    }
  }
  function camAges() { document.querySelectorAll('#camgrid .camtile').forEach(t => { const a = Number(t.dataset.at), el = t.querySelector('.camage');
    const lv = !!CAMV.live && !!a && Date.now() - a < 4000;
    if (el) { el.textContent = lv ? 'LIVE' : a ? Math.round((Date.now() - a) / 1000) + ' s' : ''; el.classList.toggle('live', lv); } }); }
  function camFocus(i) {
    const C = cfg.cameras, n = C.list.length; i = ((i % n) + n) % n; CAMV.focus = i;
    $('camgridwrap').hidden = true; $('camfocus').hidden = false; $('camfname').textContent = C.list[i].name;
    const img = $('camfimg'), g = document.querySelector(`#camgrid [data-cam="${i}"] img`);
    liveOff(img); delete img.dataset.failed;
    $('camfocus').classList.remove('ok', 'err');
    if (g && g.src && !g.dataset.live) { img.src = g.src; $('camfocus').classList.add('ok'); } else img.removeAttribute('src');
    if (CAMV.live) CAMV.flive = true;
    if (CAMV.flive) liveOn(img, C.list[i].entity);
    camLiveUi();
  }
  function camLiveUi() {
    document.querySelectorAll('#camlive [data-camlive]').forEach(b => b.classList.toggle('sel', (b.dataset.camlive === '1') === !!CAMV.live));
    const h = $('camhint'); if (h) h.textContent = CAMV.live ? 'Ny bild ungefär varje sekund. Tryck på en kamera för riktig livebild' : `Uppdateras var ${(cfg.cameras && cfg.cameras.refresh_seconds) || 10}:e sekund`;
    const f = document.querySelector('[data-camflive]'); if (f) { f.classList.toggle('on', !!CAMV.flive); f.textContent = CAMV.flive ? '● Live' : 'Live'; }
  }
  document.addEventListener('click', e => {
    if (drawerOpen !== 'cameras') return;
    const t = e.target.closest('[data-cam],[data-camback],[data-camnav],[data-camlive],[data-camflive]'); if (!t) return;
    if (t.dataset.cam != null) camFocus(+t.dataset.cam);
    else if (t.dataset.camlive != null) { CAMV.live = t.dataset.camlive === '1'; document.querySelectorAll('#camgrid img').forEach(i => delete i.dataset.failed); camLiveUi(); }
    else if (t.hasAttribute('data-camflive')) { CAMV.flive = !CAMV.flive; const img = $('camfimg'); delete img.dataset.failed; if (CAMV.flive) liveOn(img, cfg.cameras.list[CAMV.focus].entity); else liveOff(img); camLiveUi(); }
    else if (t.hasAttribute('data-camback')) { CAMV.focus = null; liveOff($('camfimg')); $('camfocus').hidden = true; $('camgridwrap').hidden = false; }
    else camFocus(CAMV.focus + Number(t.dataset.camnav));
  });
  // Hus-info: luft, dörrar, rörelse, vattenläckor, brandvarnare
  function infoCtl() {
    const I = cfg.info; if (!I) return '';
    const sec = (title, sum, cls, tiles) => `<div class="isec"><div class="ihead"><span class="eyebrow">${esc(title)}</span>${pill(sum, cls)}</div><div class="igrid">${tiles}</div></div>`;
    const tile = (name, val, cls, extra) => `<div class="itile ${cls || ''}"><span>${esc(name)}</span><b>${val}</b>${extra || ''}</div>`;
    const dead = s => !s || s.state === 'unavailable' || s.state === 'unknown';
    let worst = -1;
    const air = (I.air || []).map(a => { const v = num(a.entity); const l = v == null ? -1 : v < a.t[0] ? 0 : v < a.t[1] ? 1 : v < a.t[2] ? 2 : 3; worst = Math.max(worst, l);
      return tile(a.name, v == null ? '–' : nf(v, 0) + (a.unit ? `<small> ${esc(a.unit)}</small>` : ''), ['ok', '', 'mid', 'warn'][l] || 'off', `<i class="ibar"><em style="width:${v == null ? 0 : Math.min(100, v / a.max * 100)}%"></em></i>`); }).join('');
    let open = 0; const doors = (I.doors || []).map(d => { const s = st(d.entity); const o = s && s.state === 'on'; if (o) open++;
      return tile(d.name, dead(s) ? 'Offline' : o ? 'Öppen' : 'Stängd', dead(s) ? 'off' : o ? 'warn' : 'ok', o && s.last_updated ? `<small>${ago(s.last_updated)}</small>` : ''); }).join('');
    let act = 0; const motion = (I.motion || []).map(d => { const s = st(d.entity); const o = s && s.state === 'on'; if (o) act++;
      return tile(d.name, dead(s) ? 'Offline' : o ? (d.camera ? 'Person!' : 'Rörelse') : 'Lugnt', dead(s) ? 'off' : o ? (d.camera ? 'warn' : 'mid') : 'ok', !o && s && s.last_updated ? `<small>${ago(s.last_updated) === 'nyss' ? 'nyss' : ago(s.last_updated) + ' sedan'}</small>` : ''); }).join('');
    let leak = 0, loff = 0; const leaks = (I.leaks || []).map(d => { const s = st(d.entity); const o = s && s.state === 'on'; if (o) leak++; if (dead(s)) loff++;
      return tile(d.name, dead(s) ? 'Offline' : o ? 'LÄCKA!' : 'Torrt', dead(s) ? 'off' : o ? 'alarm' : 'ok'); }).join('');
    let fire = 0, chk = 0; const smoke = (I.smoke || []).map(d => { const s = st(d.entity); const o = s && s.state === 'on';
      const bat = (d.bat && (st(d.bat) || {}).state === 'on') || (d.batpct && num(d.batpct) != null && num(d.batpct) < 20), fault = d.fault && (st(d.fault) || {}).state === 'on', test = d.test && (st(d.test) || {}).state === 'on';
      let v = 'OK', c = 'ok'; if (o) { v = 'RÖK!'; c = 'alarm'; fire++; } else if (test) { v = 'Test'; c = 'mid'; } else if (dead(s)) { v = 'Offline'; c = 'off'; chk++; } else if (fault) { v = 'Fel'; c = 'mid'; chk++; } else if (bat) { v = 'Batteri'; c = 'mid'; chk++; }
      return tile(d.name, v, c); }).join('');
    return sec('Luftkvalitet', worst < 0 ? '–' : ['Bra', 'Okej', 'Sämre', 'Dålig'][worst], ['ok', '', 'mid', 'warn'][worst] || '', air)
      + sec('Dörrar', open ? open + (open === 1 ? ' öppen' : ' öppna') : 'Allt stängt', open ? 'warn' : 'ok', doors)
      + sec('Rörelse', act ? act + ' aktiva' : 'Lugnt', act ? 'mid' : 'ok', motion)
      + sec('Vattenläckor', leak ? 'LÄCKA' : loff ? loff + ' offline' : 'Torrt', leak ? 'alarm' : loff ? 'mid' : 'ok', leaks)
      + sec('Brandvarnare', fire ? 'BRAND' : chk ? chk + ' behöver koll' : 'Inga larm', fire ? 'alarm' : chk ? 'mid' : 'ok', smoke)
      + waterSec(sec, tile, dead);
  }
  // Hydrofor och pumpar, som hydrofor- och pumpkorten i HA
  function waterSec(sec, tile, dead) {
    const W = (cfg.info || {}).water; if (!W) return '';
    const kwh = id => { const v = id ? num(id) : null; return v == null ? '' : `${nf(v, v < 1 ? 2 : 1)} kWh`; };
    const sm = (...x) => { const t = x.filter(Boolean).join(' · '); return t ? `<small>${esc(t)}</small>` : ''; };
    let warn = 0, run = [];
    const out = [];
    const H = W.hydrofor;
    if (H) {
      const s = st(H.entity), on = !!s && s.state === 'on', w = num(H.power), rt = num(H.runtime_today), rm = num(H.runtime_month), t = num(H.temperature), hum = num(H.humidity);
      const longRun = H.warn_runtime && rt != null && rt > H.warn_runtime, cold = H.warn_temp != null && t != null && t < H.warn_temp;
      if (on) run.push('Hydroforn');
      if (longRun || cold || dead(s)) warn++;
      const hm2 = h => h == null ? '' : h < 1 ? Math.round(h * 60) + ' min' : nf(h, 1) + ' h';
      out.push(tile('Hydrofor', dead(s) ? 'Offline' : on ? 'Pumpar' : 'Vilar', dead(s) ? 'off' : longRun ? 'warn' : on ? 'mid' : 'ok',
        sm(on && w != null ? Math.round(w) + ' W' : '', rt != null ? `${hm2(rt)} idag` : '', !on && rm != null ? `${hm2(rm)} i mån` : '', longRun ? 'lång drifttid, kolla läckor' : '')));
      out.push(tile('Pumprum', t == null ? '–' : `${nf(t, 1)}<small> °C</small>`, cold ? 'warn' : 'ok', sm(hum != null ? `${nf(hum, 0)} % fukt` : '', cold ? 'frostrisk' : '')));
      const ct = num(H.cost_today), cm = num(H.cost_month);
      out.push(tile('Hydrofor el', kwh(H.energy_today) ? kwh(H.energy_today).replace(' kWh', '<small> kWh idag</small>') : '–', '',
        sm(ct != null ? `${nf(ct, 1)} kr idag` : '', kwh(H.energy_month) ? `månad ${kwh(H.energy_month)}${cm != null ? ` (${nf(cm, 0)} kr)` : ''}` : '')));
    }
    for (const P of W.pumps || []) {
      const w = num(P.power), sw = P.switch ? st(P.switch) : null, ps = st(P.power);
      const off = !!sw && sw.state === 'off', on = w != null && w >= (P.threshold || 10);
      const since = on && ps && ps.last_changed ? (Date.now() - Date.parse(ps.last_changed)) / 60000 : 0;
      const longRun = on && P.warn_run_minutes && since > P.warn_run_minutes;
      const bad = (off && P.warn_off) || longRun || dead(ps);
      if (bad) warn++; if (on) run.push(P.name);
      out.push(tile(P.name, dead(ps) ? 'Offline' : off ? 'Avstängd' : on ? 'Går' : 'Vilar', dead(ps) ? 'off' : bad ? 'warn' : on ? 'mid' : 'ok',
        sm(on && w != null ? Math.round(w) + ' W' : '', kwh(P.energy_today) ? `${kwh(P.energy_today)} idag` : '', off && P.warn_off ? 'uttaget är av!' : '', longRun ? 'går länge' : '')));
    }
    const sum = warn ? warn + ' att kolla' : run.length ? run.join(', ') + ' går' : 'Allt lugnt';
    return sec('Vatten och pumpar', sum, warn ? 'warn' : run.length ? 'mid' : 'ok', out.join(''));
  }
  // Media som spelar och tv som är på (visas överst i kiosken)
  const mediaOff = {};
  function mediaHtml() {
    const M = cfg.media; if (!M) return '';
    // tv-apparaterna först, sedan det som spelar, sist pausade
    const rank = p => { const s = st(p.entity); return (p.tv ? 0 : 2) + (s && s.state === 'playing' ? 0 : 1); };
    const now = Date.now();
    return [...M.players].filter(p => !(SET.media_hidden || []).includes(p.entity)).sort((a, b) => rank(a) - rank(b)).map(p => {
      const s = st(p.entity); if (!s) return '';
      // nyss avstängd: döljs direkt i stället för att vänta på att tv:n rapporterar off
      const off = mediaOff[p.entity];
      if (off) { if (now < off.until && s.state !== 'off') return ''; delete mediaOff[p.entity]; }
      const show = p.tv ? !['off', 'unavailable', 'unknown', 'standby'].includes(s.state) : s.state === 'playing' || s.state === 'paused';
      if (!show) return '';
      const a = s.attributes || {}, title = a.media_title || a.app_name || a.source || (s.state === 'on' ? 'På' : ''), sub = [a.media_artist || a.media_series_title, a.media_title ? a.app_name : ''].filter(Boolean).join(' · ');
      const play = s.state === 'playing';
      const b = (cmd, svg, t) => `<button data-mcmd="${cmd}" data-ment="${esc(p.entity)}" aria-label="${t}"><svg viewBox="0 0 24 24">${svg}</svg></button>`;
      return `<div class="kmp ${play ? 'play' : ''}" data-mopen="${esc(p.entity)}"><span class="kmi"><svg viewBox="0 0 24 24">${p.tv ? '<rect x="3" y="5" width="18" height="12" rx="1.5"/><path d="M8 21h8M12 17v4"/>' : '<rect x="6" y="3" width="12" height="18" rx="2"/><circle cx="12" cy="14" r="3.5"/><circle cx="12" cy="7" r="1"/>'}</svg></span>
        <div class="kmt"><b>${esc(p.name)}</b><small>${esc(title)}${sub ? ' · ' + esc(sub) : ''}</small></div>
        <span class="kmb">${b('volume_down', '<path d="M5 12h14"/>', 'Sänk')}${b('media_play_pause', play ? '<path d="M8 5v14M16 5v14"/>' : '<path d="M7 5l12 7-12 7z"/>', play ? 'Paus' : 'Spela')}${b('volume_up', '<path d="M5 12h14M12 5v14"/>', 'Höj')}${p.tv ? b('turn_off', '<path d="M12 3v8M6.3 7.3a8 8 0 1 0 11.4 0"/>', 'Stäng av') : b('media_next_track', '<path d="M6 5l9 7-9 7zM18 5v14"/>', 'Nästa')}</span></div>`;
    }).join('');
  }
  // Mediapanelen: alla enheter (även avstängda) och radio på valda högtalare (Patrik 2026-11-20)
  const MSEL_KEY = 'obs-media-sel';
  let msel = (() => { try { const v = JSON.parse(localStorage.getItem(MSEL_KEY)); if (v && Array.isArray(v.targets)) return v; } catch {} return { station: null, targets: [] }; })();
  const msave = () => { try { localStorage.setItem(MSEL_KEY, JSON.stringify(msel)); } catch {} };
  const M_ICON = { tv: '<rect x="3" y="5" width="18" height="12" rx="1.5"/><path d="M8 21h8M12 17v4"/>', spk: '<rect x="6" y="3" width="12" height="18" rx="2"/><circle cx="12" cy="14" r="3.5"/><circle cx="12" cy="7" r="1"/>', grp: '<rect x="2.5" y="6" width="8" height="13" rx="1.5"/><rect x="13.5" y="6" width="8" height="13" rx="1.5"/><circle cx="6.5" cy="14" r="2"/><circle cx="17.5" cy="14" r="2"/>' };
  const M_STATE = { playing: 'Spelar', paused: 'Pausad', idle: 'Ledig', on: 'På', off: 'Av', standby: 'Av', unavailable: 'Går inte att nå', unknown: 'Okänt', buffering: 'Laddar' };
  const mShown = p => !(SET.media_hidden || []).includes(p.entity);
  function mediaRow(p) {
    const s = st(p.entity); if (!s) return '';
    const a = s.attributes || {}, active = ['playing', 'paused', 'buffering'].includes(s.state) || (p.tv && s.state === 'on');
    const title = active ? (a.media_title || a.app_name || a.source || M_STATE[s.state]) : M_STATE[s.state] || s.state;
    const sub = active ? [a.media_artist || a.media_series_title, a.media_title ? a.app_name : ''].filter(Boolean).join(' · ') : '';
    const vol = Number.isFinite(+a.volume_level) && active ? ` · ${Math.round(a.volume_level * 100)} %` : '';
    const play = s.state === 'playing';
    const b = (cmd, svg, t) => `<button data-mcmd="${cmd}" data-ment="${esc(p.entity)}" aria-label="${t}"><svg viewBox="0 0 24 24">${svg}</svg></button>`;
    const btns = active ? `${b('volume_down', '<path d="M5 12h14"/>', 'Sänk')}${b('media_play_pause', play ? '<path d="M8 5v14M16 5v14"/>' : '<path d="M7 5l12 7-12 7z"/>', play ? 'Paus' : 'Spela')}${b('volume_up', '<path d="M5 12h14M12 5v14"/>', 'Höj')}${p.tv ? b('turn_off', '<path d="M12 3v8M6.3 7.3a8 8 0 1 0 11.4 0"/>', 'Stäng av') : b('media_stop', '<rect x="6" y="6" width="12" height="12" rx="1.5"/>', 'Stoppa')}` : '';
    return `<div class="kmp mrow2 ${play ? 'play' : ''} ${active ? '' : 'idle'}${s.state === 'unavailable' ? ' gone' : ''}" data-mopen="${esc(p.entity)}"><span class="kmi"><svg viewBox="0 0 24 24">${p.tv ? M_ICON.tv : M_ICON.spk}</svg></span>
      <div class="kmt"><b>${esc(p.name)}</b><small>${esc(title)}${sub ? ' · ' + esc(sub) : ''}${vol}</small></div><span class="kmb">${btns}</span></div>`;
  }
  function mediaCtl() {
    const M = cfg.media; if (!M) return '<p class="dnote">Inga mediaspelare i config.</p>';
    const stations = M.stations || [], targets = [...(M.groups || []).map(g => ({ ...g, grp: true })), ...M.players.filter(p => !p.tv)].filter(mShown);
    const ok = new Set(targets.map(t => t.entity)); msel.targets = msel.targets.filter(t => ok.has(t));
    if (!stations.some(x => x.id === msel.station)) msel.station = stations[0] ? stations[0].id : null;
    const stn = stations.find(x => x.id === msel.station), n = msel.targets.length;
    const chip = t => { const s = st(t.entity) || {}, on = msel.targets.includes(t.entity), gone = s.state === 'unavailable';
      return `<button class="mchip${on ? ' on' : ''}${s.state === 'playing' ? ' live' : ''}" data-mtgt="${esc(t.entity)}" ${gone ? 'disabled' : ''} aria-pressed="${on}"><svg viewBox="0 0 24 24">${t.grp ? M_ICON.grp : M_ICON.spk}</svg>${esc(t.name)}</button>`; };
    const radio = stations.length ? `<section class="sx mradio"><div class="sh">Starta radio</div>
      <div class="mchips">${stations.map(x => `<button class="mchip stn${x.id === msel.station ? ' on' : ''}" data-mstn="${esc(x.id)}" aria-pressed="${x.id === msel.station}">${esc(x.name)}</button>`).join('')}</div>
      <div class="msub">Spela på</div>
      <div class="mchips">${targets.map(chip).join('')}</div>
      <button class="mgo" data-mradio ${stn && n ? '' : 'disabled'}><svg viewBox="0 0 24 24"><path d="M7 5l12 7-12 7z"/></svg>${stn && n ? `Spela ${esc(stn.name)} på ${n === 1 ? esc(targets.find(t => t.entity === msel.targets[0]).name) : n + ' högtalare'}` : 'Välj minst en högtalare'}</button></section>` : '';
    return radio + mediaList();
  }
  function mediaList() {
    const M = cfg.media; if (!M) return '';
    const rank = p => { const s = (st(p.entity) || {}).state; return s === 'playing' ? 0 : s === 'paused' || (p.tv && s === 'on') ? 1 : s === 'unavailable' ? 3 : 2; };
    const list = [...M.players].filter(mShown).sort((a, b) => rank(a) - rank(b) || (b.tv ? 1 : 0) - (a.tv ? 1 : 0)).map(mediaRow).join('');
    return `<section class="sx"><div class="sh">Alla enheter</div><div class="kmlist">${list}</div></section>`;
  }
  // ---------- Spelarpopup (Patrik 2026-11-20): tryck på en mediaenhet för volym, uppspelning och ström ----------
  let mpEnt = null, mpEl = null, mpHold = 0, mpLast = '';
  const MP_SRC = e => 'api/media_img?e=' + encodeURIComponent(e);
  function mpHtml() {
    const M = cfg.media || {}, p = (M.players || []).find(x => x.entity === mpEnt); if (!p) return '';
    const s = st(p.entity) || { state: 'unavailable', attributes: {} }, a = s.attributes || {};
    const on = !['off', 'unavailable', 'unknown', 'standby'].includes(s.state), play = s.state === 'playing';
    const active = ['playing', 'paused', 'buffering'].includes(s.state);
    const vol = Number.isFinite(+a.volume_level) ? Math.round(a.volume_level * 100) : null, muted = !!a.is_volume_muted;
    const title = active ? (a.media_title || a.app_name || a.source || M_STATE[s.state]) : (M_STATE[s.state] || s.state);
    const sub = active ? [a.media_artist || a.media_series_title, a.media_album_name].filter(Boolean).join(' · ') : '';
    const src = active ? [a.app_name, a.source].filter((x, i, arr) => x && arr.indexOf(x) === i).join(' · ') : '';
    const b = (cmd, svg, t, cls = '') => `<button class="mpb ${cls}" data-mcmd="${cmd}" data-ment="${esc(p.entity)}" aria-label="${t}" title="${t}"><svg viewBox="0 0 24 24">${svg}</svg></button>`;
    const art = active ? `<img src="${MP_SRC(p.entity)}&t=${encodeURIComponent(a.media_title || '')}" alt="">` : '';
    const list = Array.isArray(a.source_list) ? a.source_list.slice(0, 40) : [];
    return `<div class="mpbox" role="dialog" aria-modal="true" aria-label="${esc(p.name)}">
      <div class="mphead"><span class="kmi"><svg viewBox="0 0 24 24">${p.tv ? M_ICON.tv : M_ICON.spk}</svg></span><div><div class="eyebrow">${esc(M_STATE[s.state] || s.state)}</div><h3>${esc(p.name)}</h3></div>
        <button class="mpx" data-mpclose aria-label="Stäng">×</button></div>
      <div class="mpart${art ? '' : ' none'}">${art}<svg viewBox="0 0 24 24">${p.tv ? M_ICON.tv : '<path d="M9 18V5l11-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>'}</svg></div>
      <div class="mpmeta"><b>${esc(title || '')}</b>${sub ? `<span>${esc(sub)}</span>` : ''}${src ? `<small>${esc(src)}</small>` : ''}</div>
      ${on ? `<div class="mpctl">${b('media_previous_track', '<path d="M18 5l-9 7 9 7zM6 5v14"/>', 'Föregående')}${b('media_play_pause', play ? '<path d="M8 5v14M16 5v14"/>' : '<path d="M7 5l12 7-12 7z"/>', play ? 'Paus' : 'Spela', 'big')}${b('media_next_track', '<path d="M6 5l9 7-9 7zM18 5v14"/>', 'Nästa')}</div>` : ''}
      ${on && vol == null ? `<div class="mpvol novol">${b('volume_down', '<path d="M5 12h14"/>', 'Sänk')}<span class="mpvl">Volym</span>${b('volume_up', '<path d="M5 12h14M12 5v14"/>', 'Höj')}</div>` : ''}
      ${on && vol != null ? `<div class="mpvol"><button class="mpb${muted ? ' on' : ''}" data-mpmute="${muted ? 0 : 1}" aria-label="${muted ? 'Ljud på' : 'Ljud av'}" title="${muted ? 'Ljud på' : 'Ljud av'}"><svg viewBox="0 0 24 24">${muted ? '<path d="M4 9h4l5-4v14l-5-4H4zM17 9l5 6M22 9l-5 6"/>' : '<path d="M4 9h4l5-4v14l-5-4H4zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>'}</svg></button>
        ${b('volume_down', '<path d="M5 12h14"/>', 'Sänk')}<input type="range" min="0" max="100" step="1" value="${vol}" data-mpvol aria-label="Volym" style="--v:${vol}%">${b('volume_up', '<path d="M5 12h14M12 5v14"/>', 'Höj')}<b class="mpv">${vol} %</b></div>` : ''}
      ${on && list.length > 1 ? `<label class="mpsrc">Källa <select data-mpsrc>${list.map(x => `<option${x === a.source ? ' selected' : ''}>${esc(x)}</option>`).join('')}</select></label>` : ''}
      <div class="mpfoot">${s.state === 'unavailable' ? '<span class="dnote">Enheten går inte att nå just nu.</span>' : on ? (p.tv ? b('turn_off', '<path d="M12 3v8M6.3 7.3a8 8 0 1 0 11.4 0"/>', 'Stäng av', 'wide') : active ? b('media_stop', '<rect x="6" y="6" width="12" height="12" rx="1.5"/>', 'Stoppa', 'wide') : '') : b('turn_on', '<path d="M12 3v8M6.3 7.3a8 8 0 1 0 11.4 0"/>', 'Slå på', 'wide')}</div>
    </div>`;
  }
  function mpRender(force) {
    if (!mpEl || mpEl.hidden) return;
    if (!force && Date.now() < mpHold) return; // medan reglaget dras
    const h = mpHtml(); if (!h) return mpClose();
    if (h === mpLast) return; mpLast = h; mpEl.innerHTML = h;
    // knapparna får text bredvid ikonen i foten
    mpEl.querySelectorAll('.mpb.wide').forEach(x => x.insertAdjacentHTML('beforeend', `<span>${esc(x.getAttribute('aria-label'))}</span>`));
  }
  function mpOpen(ent) {
    mpEnt = ent; mpLast = '';
    if (!mpEl) { mpEl = document.createElement('div'); mpEl.className = 'mpmodal'; mpEl.hidden = true; document.body.appendChild(mpEl); }
    mpEl.hidden = false; mpRender(true); requestAnimationFrame(() => mpEl.classList.add('open'));
  }
  function mpClose() { if (!mpEl) return; mpEl.classList.remove('open'); mpEnt = null; setTimeout(() => { if (!mpEnt) mpEl.hidden = true; }, 220); }
  window.addEventListener('obs-render', () => mpRender());
  document.addEventListener('error', e => { const i = e.target; if (i && i.tagName === 'IMG' && i.closest && i.closest('.mpart')) { i.remove(); const p = mpEl && mpEl.querySelector('.mpart'); if (p) p.classList.add('none'); } }, true);
  document.addEventListener('click', e => {
    if (mpEl && !mpEl.hidden) {
      if (e.target === mpEl || e.target.closest('[data-mpclose]')) return mpClose();
      const m = e.target.closest('[data-mpmute]'); if (m) { sendCtl({ action: 'media_mute', entity: mpEnt, value: m.dataset.mpmute === '1' }, true); return; }
    }
    if (e.target.closest('[data-mcmd],button,a,input,select')) return;
    const row = e.target.closest('[data-mopen]'); if (row && !editing) { e.stopPropagation(); mpOpen(row.dataset.mopen); }
  });
  document.addEventListener('input', e => {
    const r = e.target.closest && e.target.closest('[data-mpvol]'); if (!r) return;
    mpHold = Date.now() + 4000; r.style.setProperty('--v', r.value + '%');
    const v = mpEl.querySelector('.mpv'); if (v) v.textContent = r.value + ' %';
  });
  document.addEventListener('change', e => {
    const r = e.target.closest && e.target.closest('[data-mpvol]');
    if (r) { mpHold = Date.now() + 2500; sendCtl({ action: 'media_vol', entity: mpEnt, value: +r.value / 100 }, true); return; }
    const sel = e.target.closest && e.target.closest('[data-mpsrc]');
    if (sel) sendCtl({ action: 'media_source', entity: mpEnt, value: sel.value }, true);
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && mpEl && !mpEl.hidden) mpClose(); });
  // ---------- Music Assistant: Radio / Spellistor / Sök, spela på valda högtalare (0.51.0) ----------
  const MUS_KEY = 'obs-music-sel';
  const mus = { tab: 'radio', q: '', lib: {}, libAt: 0, res: null, busy: false, err: '', sel: null, targets: [] };
  try { const v = JSON.parse(localStorage.getItem(MUS_KEY)); if (v) { if (Array.isArray(v.targets)) mus.targets = v.targets; } } catch {}
  const musSave = () => { try { localStorage.setItem(MUS_KEY, JSON.stringify({ targets: mus.targets, tab: mus.tab })); } catch {} };
  const musRender = () => { if (drawerOpen === 'media') renderDrawerStats(); };
  async function musLoad(force) {
    if (!force && Date.now() - mus.libAt < 5 * 60 * 1000) return;
    mus.libAt = Date.now();
    await Promise.all(['playlist', 'radio'].map(async t => {
      try { const r = await fetch('api/music/library?type=' + t, { cache: 'no-store' }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText); mus.lib[t] = (await r.json()).items; }
      catch (e) { mus.lib[t] = mus.lib[t] || []; mus.err = 'Kunde inte hämta från Music Assistant (' + e.message + ').'; mus.libAt = 0; }
    }));
    musRender();
  }
  async function musSearch(q) {
    mus.q = q; mus.tab = 'search'; mus.busy = true; mus.err = ''; musRender();
    try { const r = await fetch('api/music/search?q=' + encodeURIComponent(q), { cache: 'no-store' }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText); mus.res = await r.json(); }
    catch (e) { mus.err = 'Sökningen misslyckades (' + e.message + ').'; mus.res = null; }
    mus.busy = false; musSave(); musRender();
  }
  const MUS_T = { track: 'Låt', album: 'Album', artist: 'Artist', playlist: 'Spellista', radio: 'Radio' };
  function musItem(x) {
    const on = mus.sel && mus.sel.uri === x.uri;
    const pic = x.img ? `<img src="${esc(x.img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<svg viewBox="0 0 24 24"><path d="M9 18V5l11-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/></svg>`;
    return `<button class="mitem${on ? ' on' : ''}" data-muri="${esc(x.uri)}" data-mtype="${esc(x.type)}" data-mname="${esc(x.name)}"><span class="mpic${x.type === 'artist' ? ' round' : ''}">${pic}</span><span class="mtx"><b>${esc(x.name)}</b><small>${esc([MUS_T[x.type] || x.type, x.by].filter(Boolean).join(' · '))}</small></span></button>`;
  }
  function musicCtl() {
    const M = cfg.media, A = M.ma;
    const targets = [...(A.groups || []).map(g => ({ ...g, grp: true })), ...(A.players || [])].filter(mShown);
    const ok = new Set(targets.map(t => t.entity)); mus.targets = mus.targets.filter(t => ok.has(t));
    const stations = (M.stations || []).filter(x => !(mus.lib.radio || []).some(r => r.name === x.name)).map(x => ({ uri: x.url, name: x.name, type: 'radio', img: null, by: '' }));
    let body;
    if (mus.tab === 'search') {
      const g = mus.res && mus.res.groups;
      body = mus.busy ? '<p class="dnote">Söker …</p>' : !g ? '<p class="dnote">Sök efter en låt, artist, album, spellista eller radiokanal.</p>'
        : ['artist', 'track', 'album', 'playlist', 'radio'].filter(k => (g[k] || []).length).map(k => `<div class="msub">${{ artist: 'Artister', track: 'Låtar', album: 'Album', playlist: 'Spellistor', radio: 'Radio' }[k]}</div><div class="mitems">${g[k].map(musItem).join('')}</div>`).join('') || '<p class="dnote">Inga träffar.</p>';
    } else if (mus.tab === 'radio') {
      const items = [...(mus.lib.radio || []), ...stations];
      body = `<div class="mitems">${items.map(musItem).join('')}</div>`;
    } else {
      const items = mus.lib.playlist;
      body = !items ? '<p class="dnote">Hämtar spellistor …</p>' : items.length ? `<div class="mitems">${items.map(musItem).join('')}</div>` : '<p class="dnote">Inga spellistor i Music Assistant.</p>';
    }
    const tab = (id, label) => `<button class="${mus.tab === id ? 'on' : ''}" data-mtab="${id}">${label}</button>`;
    const chip = t => { const on = mus.targets.includes(t.entity); return `<button class="mchip${on ? ' on' : ''}" data-mtgt2="${esc(t.entity)}" aria-pressed="${on}"><svg viewBox="0 0 24 24">${t.grp ? M_ICON.grp : M_ICON.spk}</svg>${esc(t.name)}</button>`; };
    const n = mus.targets.length, one = n === 1 ? targets.find(t => t.entity === mus.targets[0]) : null;
    return `<section class="sx mmusic"><div class="sh">Spela musik</div>
      <div class="mtabs">${tab('radio', 'Radio')}${tab('playlist', 'Spellistor')}${tab('search', 'Sök')}</div>
      <form class="msearch" data-msearch><input type="search" name="q" value="${esc(mus.q)}" placeholder="Sök låt, artist, album, spellista …" autocomplete="off" enterkeyhint="search"><button type="submit">Sök</button></form>
      ${mus.err ? `<p class="dnote warn">${esc(mus.err)}</p>` : ''}
      <div class="mbody" data-tab="${mus.tab}">${body}</div>
      <div class="msub">Spela på</div>
      <div class="mchips">${targets.map(chip).join('')}</div>
      <button class="mgo" data-mplay ${mus.sel && n ? '' : 'disabled'}><svg viewBox="0 0 24 24"><path d="M7 5l12 7-12 7z"/></svg>${!mus.sel ? 'Välj något att spela' : !n ? 'Välj minst en högtalare' : `Spela ${esc(mus.sel.name)} på ${one ? esc(one.name) : n + ' högtalare'}`}</button></section>`;
  }
  document.addEventListener('submit', e => {
    const f = e.target.closest('[data-msearch]'); if (!f) return;
    e.preventDefault(); const q = f.q.value.trim(); if (q) { f.q.blur(); musSearch(q); }
  }, true);
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-mtab],[data-muri],[data-mtgt2],[data-mplay]'); if (!t) return;
    e.stopPropagation();
    if (t.dataset.mtab) { mus.tab = t.dataset.mtab; if (t.dataset.mtab === 'search') setTimeout(() => { const i = document.querySelector('[data-msearch] input'); if (i) i.focus(); }, 30); }
    else if (t.dataset.muri) mus.sel = mus.sel && mus.sel.uri === t.dataset.muri ? null : { uri: t.dataset.muri, type: t.dataset.mtype, name: t.dataset.mname };
    else if (t.dataset.mtgt2) { const x = t.dataset.mtgt2; mus.targets = mus.targets.includes(x) ? mus.targets.filter(y => y !== x) : [...mus.targets, x]; }
    else if (t.hasAttribute('data-mplay')) {
      if (!mus.sel || !mus.targets.length) return;
      t.disabled = true;
      sendCtl({ action: 'music', value: { uri: mus.sel.uri, type: mus.sel.type, targets: mus.targets } }, true).then(ok => { if (ok) toast(`Startar ${mus.sel.name} …`); musRender(); });
      return;
    }
    musSave(); musRender();
  }, true);
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-mstn],[data-mtgt],[data-mradio]'); if (!t) return;
    e.stopPropagation();
    if (t.dataset.mstn) msel.station = t.dataset.mstn;
    else if (t.dataset.mtgt) { const x = t.dataset.mtgt; msel.targets = msel.targets.includes(x) ? msel.targets.filter(y => y !== x) : [...msel.targets, x]; }
    else if (t.hasAttribute('data-mradio')) {
      if (!msel.station || !msel.targets.length) return;
      t.disabled = true;
      sendCtl({ action: 'radio', value: { station: msel.station, targets: msel.targets } }, true).then(ok => { if (ok) toast('Startar radion …'); renderDrawerStats(); });
    }
    msave(); renderDrawerStats();
  }, true);
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-mcmd]'); if (!b) return;
    e.stopPropagation();
    if (b.dataset.mcmd === 'turn_off') { if (!isArmed('moff:' + b.dataset.ment)) { armed = { k: 'moff:' + b.dataset.ment, t: Date.now() }; return toast('Tryck igen för att stänga av tv:n.'); } armed = null; }
    const ent = b.dataset.ment, cmd = b.dataset.mcmd;
    if (cmd === 'turn_off') { mediaOff[ent] = { until: Date.now() + 90000 }; refresh(); }
    sendCtl({ action: 'media', entity: ent, value: cmd }, true).then(ok => { if (!ok && cmd === 'turn_off') { delete mediaOff[ent]; refresh(); } });
  }, true);
  function lightsCtl() {
    const L = cfg.lights; if (!L) return '<p class="dnote">Inga lampor i config.</p>';
    const on = L.groups.flatMap(g => g.lights).filter(l => (st(l.entity) || {}).state === 'on');
    const head = `<div class="lhead"><span><b>${on.length}</b> tända</span>${L.all_off ? `<button class="lalloff${isArmed('alloff') ? ' armed' : ''}" data-alloff ${on.length ? '' : 'disabled'}>${isArmed('alloff') ? 'Tryck igen för att släcka' : 'Släck alla'}</button>` : ''}</div>`;
    // grupper med en ljusgrupp i HA får en strömknapp i rubriken, som i Belysning-popupen
    const gbtn = g => { if (!g.entity) return ''; const s = st(g.entity), on = !!s && s.state === 'on', ok = !!s && (s.state === 'on' || s.state === 'off');
      return `<button class="lgpow ${on ? 'on' : ''}" data-light="${esc(g.entity)}" data-on="${on}" ${ok ? '' : 'disabled'} aria-label="${on ? 'Släck' : 'Tänd'} ${esc(g.name)}"><svg viewBox="0 0 24 24"><path d="M12 3v8M7 6.76a8 8 0 1 0 10 0"/></svg></button>`; };
    return head + L.groups.map(g => `<div class="lgroup"><div class="lghead"><div class="eyebrow">${esc(g.name)}</div>${gbtn(g)}</div><div class="lgrid">${g.lights.map(l => {
      const s = st(l.entity), state = s ? s.state : 'unavailable', ok = state === 'on' || state === 'off';
      const br = state === 'on' && s.attributes && s.attributes.brightness != null ? Math.round(s.attributes.brightness / 2.55) + ' %' : '';
      return `<button class="lbtn ${state === 'on' ? 'on' : ''}" data-light="${esc(l.entity)}" data-on="${state === 'on'}" ${ok ? '' : 'disabled'}>${BULB}<span>${esc(l.name)}</span><small>${ok ? (state === 'on' ? (br || 'På') : 'Av') : 'Ej nåbar'}</small></button>`;
    }).join('')}</div></div>`).join('');
  }
  let choreKid = null;
  function choresCtl() {
    const C = cfg.chores; if (!C) return '<p class="dnote">Inga sysslor i config.</p>';
    const goal = num(C.threshold) || 50;
    if (!choreKid || !C.kids.some(k => k.id === choreKid)) choreKid = (C.kids.find(k => k.id === C.default_kid) || C.kids[0]).id;
    const kids = `<div class="ckids">${C.kids.map(k => {
      const p = num(k.points) || 0, w = num(k.pending) || 0, pct = Math.min(100, p / goal * 100);
      return `<button class="ckid ${k.id === choreKid ? 'sel' : ''}" data-kid="${esc(k.id)}"><div class="cname">${esc(k.name)}</div>
        <div class="cpts"><b>${nf(p, 0)}</b><small> / ${nf(goal, 0)} p</small></div>
        <div class="cbar"><i style="width:${pct}%"></i></div><div class="cwait">${w ? `${nf(w, 0)} väntar på godkännande` : 'Inget väntar'}</div></button>`;
    }).join('')}</div>`;
    const last = st(C.last), lastTxt = last && last.state && !['unknown', 'unavailable', ''].includes(last.state) ? `<p class="clast">Senast: ${esc(last.state)}</p>` : '';
    const kid = C.kids.find(k => k.id === choreKid);
    const list = [...C.chores].sort((a, b) => a.name.localeCompare(b.name, 'sv')).map(c => {
      const k = 'chore:' + choreKid + ':' + c.id;
      return `<button class="cbtn${isArmed(k) ? ' armed' : ''}" data-chore="${esc(c.id)}"><span>${isArmed(k) ? 'Tryck igen' : esc(c.name)}</span><small>+${c.points} p</small></button>`;
    }).join('');
    return kids + lastTxt + `<div class="eyebrow">Vad har ${esc(kid.name)} gjort?</div><div class="cgrid">${list}</div><p class="dnote">Poängen läggs till när en förälder godkänner i mobilen.</p>`;
  }
  // ---------- Elpris-panelen: lägst/snitt/högst, imorgon och AI-sammanfattningen från HA ----------
  function priceDays() {
    const s = st(cfg.price), a = s ? s.attributes : {};
    const list = v => Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : [];
    return { today: list(a.today), tom: a.tomorrow_valid === false ? [] : list(a.tomorrow) };
  }
  function dayStats(arr) {
    if (!arr.length) return null;
    const sorted = [...arr].sort((x, y) => x - y), n = arr.length, mid = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
    const lo = Math.min(...arr), hi = Math.max(...arr), slot = 1440 / n;
    const at = i => { const m = Math.round(i * slot); return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
    return { lo, hi, avg: arr.reduce((x, y) => x + y, 0) / n, mid, loAt: at(arr.indexOf(lo)), hiAt: at(arr.indexOf(hi)) };
  }
  const ptile = (k, v, sub, cls) => `<div class="ptile ${cls || ''}"><span>${k}</span><b>${v}<small> kr</small></b>${sub ? `<em>${sub}</em>` : ''}</div>`;
  const pctTxt = (a, b) => { const p = Math.round((a / b - 1) * 100); return (p > 0 ? '+' : p < 0 ? '−' : '±') + Math.abs(p) + ' %'; };
  function priceTiles(d, extra = '') {
    if (!d) return '';
    return `<div class="ptiles">${ptile('Lägst', nf(d.lo, 2), 'kl ' + d.loAt, 'lo')}${ptile('Snitt', nf(d.avg, 2), 'Mitt ' + nf(d.mid, 2) + ' kr')}${ptile('Högst', nf(d.hi, 2), 'kl ' + d.hiAt, 'hi')}${extra}</div>`;
  }
  // Elprisgrafen i panelen: Idag / Imorgon / 2 dagar (sparas per enhet, utom Imorgon), peka för pris
  let pgView = (() => { try { return localStorage.getItem('obs-pgview') || 'both'; } catch { return 'both'; } })();
  function pgBlock(today, tom) {
    const view = tom.length ? pgView : 'today', g = priceGraph(today, tom, { id: 'pgd', W: 420, H: 210, fs: 10.5, view, read: true });
    return `<div class="dchart pgblk"><div class="pghead"><span>Pris över dygnet</span><span class="pgread">${g.read}</span></div><div class="pgplot">${g.svg}</div>
      <div class="pgseg" role="group" aria-label="Välj dag">${[['today', 'Idag'], ['tomorrow', 'Imorgon'], ['both', '2 dagar']].map(([v, l]) => `<button type="button" data-pgv="${v}" aria-pressed="${v === view}" ${!tom.length && v !== 'today' ? 'disabled' : ''}>${l}${!tom.length && v === 'tomorrow' ? '<small>Kommer ca 13</small>' : ''}</button>`).join('')}</div></div>`;
  }
  function pgHover(plot, x) {
    const blk = plot.closest('.pgblk'), svg = plot.querySelector('svg'); if (!svg || !blk) return;
    const r = svg.getBoundingClientRect(), vb = svg.viewBox.baseVal, t0 = +svg.dataset.t0, t1 = +svg.dataset.t1, L = +svg.dataset.l, R = +svg.dataset.r;
    let t = null;
    if (x != null) { const vx = (x - r.left) / r.width * vb.width; t = Math.max(t0, Math.min(t1 - 1, t0 + (vx - L) / (vb.width - L - R) * (t1 - t0))); }
    const { today, tom } = priceDays(), g = priceGraph(today, tom, { id: 'pgd', W: 420, H: 210, fs: 10.5, view: tom.length ? pgView : 'today', read: true, hover: t });
    plot.innerHTML = g.svg; blk.querySelector('.pgread').innerHTML = g.read;
  }
  document.addEventListener('click', e => { const b = e.target.closest('[data-pgv]'); if (!b) return; e.stopPropagation(); pgView = b.dataset.pgv; if (pgView !== 'tomorrow') try { localStorage.setItem('obs-pgview', pgView); } catch {} lastRich = null; renderDrawerStats(); });
  ['pointerdown', 'pointermove'].forEach(n => document.addEventListener(n, e => { const p = e.target.closest && e.target.closest('.pgplot'); if (p) pgHover(p, e.clientX); }));
  document.addEventListener('pointerout', e => { const p = e.target.closest && e.target.closest('.pgplot'); if (p && !p.contains(e.relatedTarget)) pgHover(p, null); });
  function priceRich() {
    const { today, tom } = priceDays(), dt = dayStats(today), dm = dayStats(tom);
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const pts = (arr, off) => arr.map((v, i) => [start.getTime() + off + i * 86400000 / arr.length, v]);
    const tomTile = dm && dt ? ptile('Imorgon', nf(dm.avg, 2), pctTxt(dm.avg, dt.avg) + ' mot idag', dm.avg > dt.avg ? 'hi' : 'lo') : '';
    let h = `<div class="eyebrow">Idag</div>${priceTiles(dt, tomTile)}` + (today.length ? pgBlock(today, tom) : '');
    h += `<div class="pday"><div class="eyebrow">Imorgon</div>` + (dm
      ? priceTiles(dm, dt ? ptile('Mot idag', (dm.avg >= dt.avg ? '+' : '−') + nf(Math.abs(dm.avg - dt.avg), 2), pctTxt(dm.avg, dt.avg) + ' i snitt', dm.avg > dt.avg ? 'hi' : 'lo') : '')
      : '<p class="dnote">Morgondagens priser kommer vid 13-tiden.</p>') + '</div>';
    const A = cfg.ai;
    if (A) {
      // AI-råd från HA (input_text.elrad_*): rubrik, status, sammanfattning och när maskinerna bör köras
      const tx = id => { const s = st(id); return id && s && s.state && !['unknown', 'unavailable'].includes(s.state) ? s.state.trim() : ''; };
      const s0 = st(A.rubrik), when = s0 && s0.last_changed ? new Date(s0.last_changed).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' }) : '';
      const status = tx(A.status).toLowerCase(), scls = /dyr/.test(status) ? 'hi' : /billig/.test(status) ? 'lo' : 'mid';
      const IC = { disk: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M5 8h14"/><circle cx="12" cy="14.5" r="3.5"/>', tvatt: '<rect x="5" y="3" width="14" height="18" rx="2"/><circle cx="12" cy="13.5" r="4.5"/><path d="M8 6h.01M11 6h3"/>', tork: '<rect x="5" y="3" width="14" height="18" rx="2"/><circle cx="12" cy="13.5" r="4.5"/><path d="M10 12c1-1 3 1 4 0M10 15c1-1 3 1 4 0"/>' };
      const rows = (A.rows || []).map(r => tx(r.entity) ? `<div class="airow"><svg viewBox="0 0 24 24" aria-hidden="true">${IC[r.icon] || IC.disk}</svg><span>${esc(tx(r.entity))}</span></div>` : '').join('');
      if (tx(A.rubrik) || tx(A.sammanfattning)) h = `<div class="aisum ${scls}"><div class="aieye"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="8" width="14" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01"/></svg>AI-råd${when ? ' · ' + when : ''}${status ? `<em class="aistat">${esc(status.charAt(0).toUpperCase() + status.slice(1))}</em>` : ''}</div>
        <div class="aihead"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5h.01"/></svg><b>${esc(tx(A.rubrik))}</b></div>
        ${tx(A.sammanfattning) ? `<p class="aitext">${esc(tx(A.sammanfattning))}</p>` : ''}${rows ? `<div class="airows">${rows}</div>` : ''}</div>` + h;
    }
    return h;
  }
  // ---------- Alla temperaturer (grupperna från temperatursidan) ----------
  let TEMPS = null;
  // En enskild temperaturgivare (tryck på en temperaturbubbla på bilden eller en ruta i Temperaturer)
  const hLabel = h => !h || h === 24 ? 'senaste 24 h' : h === 72 ? 'senaste 3 dygnen' : h === 168 ? 'senaste veckan' : `senaste ${h} h`;
  const T1 = { temp: null, hum: null, name: '', hours: 24, pts: null };
  function findSensor(temp) {
    for (const g of (TEMPS && TEMPS.groups) || []) for (const x of g.sensors) if (x.temp === temp) return x;
    return null;
  }
  function openTemp(temp, hours) {
    const pin = (cfg.temp_pins || []).find(m => m.temp === temp), x = findSensor(temp);
    if (!pin && !x) return openDrawer('temps');
    T1.temp = temp; T1.hum = (x && x.hum) || (pin && pin.hum) || null; T1.name = (pin && pin.name) || (x && x.name) || temp; T1.hours = hours || 24; T1.pts = null;
    DRAWERS.temp1.title = T1.name;
    if (!TEMPS && !hours) fetch('api/temps', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(t => { if (!t) return; TEMPS = t; const y = findSensor(temp); if (y && y.hum && !T1.hum && drawerOpen === 'temp1' && T1.temp === temp) openTemp(temp, T1.hours); }).catch(() => {});
    openDrawer('temp1');
  }
  function t1Stats() {
    const v = num(T1.temp), h = T1.hum ? num(T1.hum) : null, s = st(T1.temp);
    const vals = (T1.pts || []).map(p => +p[1]).filter(Number.isFinite);
    const out = [['Nu', v == null ? '–' : nf(v), '°C']];
    if (h != null) out.push(['Fukt', String(Math.round(h)), '%']);
    if (vals.length) out.push(['Lägst', nf(Math.min(...vals)), '°C'], ['Högst', nf(Math.max(...vals)), '°C'], ['Snitt', nf(vals.reduce((a, b) => a + b, 0) / vals.length), '°C']);
    if (s && s.last_changed) out.push(['Ändrad', new Date(s.last_changed).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' }), '']);
    return out;
  }
  function t1Ctl() {
    return `<div class="seg t1r">${[[24, '24 h'], [72, '3 dygn'], [168, '7 dygn']].map(([h, l]) => `<button type="button" data-t1h="${h}" aria-pressed="${T1.hours === h}">${l}</button>`).join('')}</div>`
      + `<button type="button" class="btn t1all" data-t1all>Alla temperaturer →</button>`;
  }
  document.addEventListener('click', e => {
    const h = e.target.closest('[data-t1h]'); if (h) { if (+h.dataset.t1h !== T1.hours) openTemp(T1.temp, +h.dataset.t1h); return; }
    if (e.target.closest('[data-t1all]')) return openDrawer('temps');
    const t = e.target.closest('[data-tsel]'); if (t) openTemp(t.dataset.tsel);
  });
  function tempsCtl() {
    if (!TEMPS) { fetch('api/temps', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(t => { TEMPS = t || { groups: [] }; renderDrawerStats(); }).catch(() => {}); return '<p class="dnote">Hämtar …</p>'; }
    const pinned = new Set((cfg.temp_pins || []).map(m => m.temp));
    return (TEMPS.groups || []).map(g => {
      const vals = g.sensors.map(x => num(x.temp)).filter(v => v != null), avg = g.avg && vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
      const tiles = g.sensors.map(x => {
        const v = num(x.temp), h = x.hum ? num(x.hum) : null, hw = x.hum_warn && h != null && h >= x.hum_warn;
        return `<div class="ttile${pinned.has(x.temp) ? ' pin' : ''}${v == null ? ' off' : ''}" data-tsel="${esc(x.temp)}" role="button" tabindex="0"><span>${esc(x.name)}</span><b>${v == null ? '–' : nf(v)}<small>°C</small></b><em class="${hw ? 'warn' : ''}">${h == null ? '' : Math.round(h) + ' % fukt'}</em></div>`;
      }).join('');
      return `<div class="tgrp"><div class="eyebrow">${esc(g.title)}${avg != null ? ' · snitt ' + nf(avg) + ' °C' : ''}</div><div class="tgrid">${tiles}</div></div>`;
    }).join('');
  }
  // ---------- Element och golvvärme (config radiators) ----------
  function radHeating(r) {
    const h = r.heating && st(r.heating); if (h && (h.state === 'on' || h.state === 'off')) return h.state === 'on';
    const w = num(r.power); if (w != null) return w > 20;
    return A(r.climate, 'hvac_action') === 'heating';
  }
  const radList = () => RADC.radiators || [];
  function radsCtl() {
    const list = radList(); if (!list.length) return '<p class="dnote">Inga element i config.</p>';
    const hot = list.filter(radHeating), W = list.reduce((a, r) => a + (num(r.power) || 0), 0), kwh = list.reduce((a, r) => a + (num(r.energy_today) || 0), 0);
    const lb = isOn(RADC.load_balancing);
    const head = `<div class="lhead"><span><b>${hot.length}</b> av ${list.length} värmer · ${Math.round(W).toLocaleString('sv-SE')} W · ${nf(kwh, 1)} kWh idag</span>${toggleBtn(RADC.price_control, 'Elprisstyrning')}</div>`
      + (lb ? '<p class="dnote rwarn">Lastbalansering är på, alla element är spärrade.</p>' : '');
    const rows = list.map(r => {
      const c = st(r.climate), ok = c && c.state !== 'unavailable' && c.state !== 'unknown', heat = c && c.state === 'heat', h = radHeating(r);
      const room = num(r.room_temperature) ?? A(r.climate, 'current_temperature'), sp = pendingVal[r.climate] != null ? pendingVal[r.climate] : A(r.climate, 'temperature');
      const blk = r.fuse_block && isOn(r.fuse_block), man = r.manual && isOn(r.manual), w = num(r.power);
      const sub = !ok ? 'Ej nåbar' : blk ? 'Säkringsspärr' : h ? `Värmer · ${Math.round(w || 0)} W` : heat ? 'Väntar' : 'Av';
      return `<div class="rrow${h ? ' heat' : ''}${ok ? '' : ' off'}"><div class="rname"><b>${esc(r.short || r.name)}</b><small class="${blk ? 'warn' : ''}">${sub}${man ? ' · manuell' : ''}</small></div>
        <div class="rroom">${room == null ? '–' : nf(room)}<small>°C</small></div>
        ${ok ? stepper('', sp, '°C', 1, 'ctemp', r.climate) : '<div></div>'}
        <button class="ctog${heat ? ' on' : ''}" data-ctl="cmode" data-entity="${esc(r.climate)}" data-v="${heat ? 'off' : 'heat'}" aria-pressed="${!!heat}" ${ok ? '' : 'disabled'}><i></i>${heat ? 'På' : 'Av'}</button></div>`;
    }).join('');
    return head + `<div class="rlist">${rows}</div><p class="dnote">Element som inte står på Manuell styrs av Node-RED och kan få nytt börvärde vid nästa prisändring.</p>`;
  }
  // ---------- Larm ----------
  const ALARM_L = { disarmed: 'Avlarmat', armed_home: 'Larmat hemma', armed_away: 'Larmat borta', armed_night: 'Larmat natt', armed_vacation: 'Larmat semester', armed_custom_bypass: 'Larmat (förbikoppling)', arming: 'Larmar på …', pending: 'Inpassering – avlarma!', triggered: 'LARMET HAR GÅTT', disarming: 'Avlarmar …', unavailable: 'Ej nåbart', unknown: 'Okänt' };
  const ALARM_M = { arm_home: 'Hemma', arm_away: 'Borta', arm_night: 'Natt', arm_vacation: 'Semester' };
  const alarmCls = state => state === 'triggered' || state === 'pending' ? 'alarm' : state === 'arming' || state === 'disarming' ? 'mid' : state && state.startsWith('armed') ? 'on' : state === 'disarmed' ? 'ok' : 'off';
  let alarmCode = '', alarmT = null, alarmBusy = false;
  const clearCode = () => { alarmCode = ''; clearTimeout(alarmT); };
  const SHIELD = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l8 3v6c0 4.6-3.4 8.1-8 9-4.6-.9-8-4.4-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg>';
  function alarmCtl() {
    const A = cfg.alarm; if (!A) return '';
    const s = st(A.entity), state = s ? s.state : 'unavailable', at = (s && s.attributes) || {}, cls = alarmCls(state);
    const isArmedState = state.startsWith('armed') || state === 'arming' || state === 'pending' || state === 'triggered';
    const needCode = isArmedState || at.code_arm_required !== false, ok = !needCode || alarmCode.length >= 4;
    const dots = alarmCode ? '●'.repeat(alarmCode.length) : '<span>Ange kod</span>';
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '⌫'].map(k => `<button data-akey="${k}"${k === 'C' || k === '⌫' ? ' class="aux"' : ''}>${k}</button>`).join('');
    const modes = isArmedState
      ? (A.allow_disarm ? `<button class="amode off" data-amode="disarm" ${ok && !alarmBusy ? '' : 'disabled'}>Avlarma</button>` : '<p class="dnote">Avlarmning från kiosken är avstängd.</p>')
      : (A.modes || []).map(m => `<button class="amode" data-amode="${m}" ${ok && !alarmBusy && state === 'disarmed' ? '' : 'disabled'}>${SHIELD}${esc(ALARM_M[m] || m)}</button>`).join('');
    const who = at.changed_by ? ' · ' + esc(at.changed_by) : '';
    return `<div class="alhead ${cls}"><span class="alic">${SHIELD}</span><div><b>${esc(ALARM_L[state] || state)}</b><small>${s && s.last_changed ? 'sedan ' + ago(s.last_changed) : ''}${who}</small></div></div>
      ${at.code_format === 'text' ? '<p class="dnote">Larmet använder textkod, det går inte att skriva här.</p>' : `<div class="alcode">${dots}</div><div class="alkeys">${keys}</div>`}
      <div class="almodes">${modes}</div><p class="dnote">Koden skickas direkt till Home Assistant och sparas inte. Tre fel koder spärrar i fem minuter.</p>`;
  }
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-akey],[data-amode]'); if (!t || !t.closest('#dctl')) return;
    e.stopPropagation();
    clearTimeout(alarmT); alarmT = setTimeout(() => { clearCode(); renderDrawerStats(); }, 30000);
    if (t.dataset.akey) {
      const k = t.dataset.akey;
      alarmCode = k === 'C' ? '' : k === '⌫' ? alarmCode.slice(0, -1) : alarmCode.length < 12 ? alarmCode + k : alarmCode;
      return renderDrawerStats();
    }
    const code = alarmCode; clearCode(); alarmBusy = true; renderDrawerStats();
    sendCtl({ action: 'alarm', entity: cfg.alarm.entity, value: { mode: t.dataset.amode, code } }, true)
      .then(ok => { alarmBusy = false; renderDrawerStats(); if (ok) toast(t.dataset.amode === 'disarm' ? 'Avlarmar.' : 'Larmar på: ' + (ALARM_M[t.dataset.amode] || '')); });
  }, true);
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-light],[data-alloff],[data-kid],[data-chore],[data-cover],[data-lockc],[data-room],[data-vacgo],[data-vaccmd],[data-vf],[data-vsel],[data-vsw],[data-vbtn]'); if (!t || !t.closest('#dctl')) return;
    e.stopPropagation();
    if (t.dataset.vf) { const s = states[cfg.vacuum.entity]; if (s) { states[cfg.vacuum.entity] = Object.assign({}, s, { attributes: Object.assign({}, s.attributes, { fan_speed: t.dataset.vf }) }); renderDrawerStats(); } return sendCtl({ action: 'vacuum_fan', entity: cfg.vacuum.entity, value: t.dataset.vf }); }
    if (t.dataset.vsel) { const s = states[t.dataset.vsel]; if (s) { states[t.dataset.vsel] = Object.assign({}, s, { state: t.dataset.v }); renderDrawerStats(); } return sendCtl({ action: 'select', entity: t.dataset.vsel, value: t.dataset.v }); }
    if (t.dataset.vsw) { const on = t.dataset.on !== 'true', s = states[t.dataset.vsw]; if (s) { states[t.dataset.vsw] = Object.assign({}, s, { state: on ? 'on' : 'off' }); renderDrawerStats(); } return sendCtl({ action: 'toggle', entity: t.dataset.vsw, value: on }); }
    if (t.dataset.vbtn) { const k = 'vbtn:' + t.dataset.vbtn; if (!isArmed(k)) return arm(k); armed = null; renderDrawerStats(); return sendCtl({ action: 'button', entity: t.dataset.vbtn }); }
    if (t.dataset.cover || t.dataset.lockc) {
      const ent = t.dataset.cover || t.dataset.lockc, k = (t.dataset.cover ? 'cov:' : 'lock:') + ent + ':' + t.dataset.cmd;
      if (!isArmed(k)) return arm(k);
      armed = null; renderDrawerStats();
      sendCtl(t.dataset.cover ? { action: 'cover', entity: ent, value: t.dataset.cmd } : { action: 'lock', entity: ent, value: t.dataset.cmd });
    } else if (t.dataset.room) {
      const on = t.dataset.on !== 'true', s = states[t.dataset.room];
      if (s) { states[t.dataset.room] = Object.assign({}, s, { state: on ? 'on' : 'off' }); renderDrawerStats(); }
      sendCtl({ action: 'toggle', entity: t.dataset.room, value: on }, true);
    } else if (t.dataset.vacgo) {
      const k = 'vac:' + t.dataset.vacgo;
      if (!isArmed(k)) return arm(k);
      armed = null; renderDrawerStats(); sendCtl({ action: 'script', entity: t.dataset.vacgo });
    } else if (t.dataset.vaccmd) sendCtl({ action: 'vacuum', entity: cfg.vacuum.entity, value: t.dataset.vaccmd });
    else if (t.dataset.light) {
      const on = t.dataset.on !== 'true';
      const s = states[t.dataset.light]; if (s) { states[t.dataset.light] = Object.assign({}, s, { state: on ? 'on' : 'off' }); renderDrawerStats(); } // visa direkt, strömmen rättar
      sendCtl({ action: 'toggle', entity: t.dataset.light, value: on }, true);
    } else if (t.hasAttribute('data-alloff')) {
      if (!isArmed('alloff')) return arm('alloff');
      armed = null; sendCtl({ action: 'lights_off' }); renderDrawerStats();
    } else if (t.dataset.kid) { choreKid = t.dataset.kid; armed = null; renderDrawerStats(); }
    else if (t.dataset.chore) {
      const k = 'chore:' + choreKid + ':' + t.dataset.chore;
      if (!isArmed(k)) return arm(k);
      armed = null; renderDrawerStats();
      const C = cfg.chores, kid = C.kids.find(x => x.id === choreKid), ch = C.chores.find(x => x.id === t.dataset.chore);
      sendCtl({ action: 'chore', value: { barn: choreKid, syssla: t.dataset.chore } }, true).then(ok => { if (ok) toast(`${kid.name}: ${ch.name.toLowerCase()} skickat för godkännande.`); });
    }
  }, true);
  const pendingVal = {}, sendT = {};
  const A = (id, k) => { const s = st(id); return s && s.attributes ? s.attributes[k] : undefined; };
  const isOn = id => !!(st(id) && st(id).state === 'on');
  const segBtns = (opts, cur, act, entity) => `<div class="seg cseg">${opts.map(([v, l]) => `<button data-ctl="${act}" data-entity="${esc(entity || '')}" data-v="${esc(v)}" aria-pressed="${String(v) === String(cur)}">${esc(l)}</button>`).join('')}</div>`;
  const toggleBtn = (id, label) => id && st(id) ? `<button class="ctog${isOn(id) ? ' on' : ''}" data-ctl="toggle" data-entity="${esc(id)}" data-v="${isOn(id) ? 'off' : 'on'}" aria-pressed="${isOn(id)}"><i></i>${esc(label)}</button>` : '';
  const stepper = (key, val, unit, dec, act, entity) => `<div class="cstep"><button data-ctl="${act}" data-entity="${esc(entity)}" data-step="-1" aria-label="Sänk">−</button><b>${val == null ? '–' : nf(val, dec)}<small>${unit}</small></b><button data-ctl="${act}" data-entity="${esc(entity)}" data-step="1" aria-label="Höj">+</button></div>`;
  const crow = (label, html) => html ? `<div class="crow"><span>${esc(label)}</span>${html}</div>` : '';
  const HVAC_L = { heat: 'Värme', cool: 'Kyla', fan_only: 'Fläkt', dry: 'Torka', auto: 'Auto', heat_cool: 'Auto', off: 'Av' };
  const FAN_L = { auto: 'Auto', quiet: 'Tyst', low: 'Låg', medium: 'Mellan', high: 'Hög' };
  const W_MODE = { cheapest: 'Billigast', solar: 'Sol', hybrid: 'Hybrid' };
  const numVal = id => pendingVal[id] != null ? pendingVal[id] : num(id);
  function ctlHeatpump() {
    const id = HPC.climate; if (!HPC.controls || !id || !st(id)) return '';
    const modes = A(id, 'hvac_modes') || [], fans = A(id, 'fan_modes') || [];
    const t = pendingVal[id] != null ? pendingVal[id] : A(id, 'temperature');
    const on = st(id).state !== 'off', fm = A(id, 'fan_mode');
    const now = `<div class="cnow"><span>Nu</span><b>${esc(HVAC_L[st(id).state] || st(id).state)}</b>${on && A(id, 'temperature') != null ? `<b>${nf(A(id, 'temperature'), 1)} °C</b>` : ''}${on && fm ? `<b>Fläkt ${esc(FAN_L[fm] || fm)}</b>` : ''}</div>`;
    return `<div class="eyebrow">Styr värmepumpen</div>${now}
      ${crow('Läge', segBtns(modes.map(m => [m, HVAC_L[m] || m]), st(id).state, 'hvac_mode'))}
      ${st(id).state !== 'off' && t != null ? crow('Måltemperatur', stepper(id, t, '°C', 1, 'temperature', id)) : ''}
      ${fans.length && st(id).state !== 'off' ? crow('Fläkt', segBtns(fans.map(f => [f, FAN_L[f] || f]), A(id, 'fan_mode'), 'fan_mode')) : ''}`;
  }
  function ctlFtx() {
    if (!FX.controls) return '';
    return `<div class="eyebrow">Styr FTX</div>
      <div class="ctogs">${toggleBtn(FX.unit, 'Aggregat på')}${toggleBtn(FX.boost, 'Forcering')}${toggleBtn(FX.away, 'Bortaläge')}${toggleBtn(FX.pressure, 'Tryckkompensering')}</div>
      ${FX.setpoint && st(FX.setpoint) ? crow('Tilluft börvärde', stepper(FX.setpoint, numVal(FX.setpoint), '°C', 0, 'number', FX.setpoint)) : ''}`;
  }
  function ctlWater() {
    const S = WC.settings || {}; if (!WC.controls) return '';
    const mode = st(S.mode);
    return `<div class="eyebrow">Styr varmvattnet</div>
      <div class="ctogs">${toggleBtn(S.boost, 'Värm nu')}${toggleBtn(S.automatic, 'Automatik')}</div>
      ${mode ? crow('Läge', segBtns((mode.attributes.options || []).map(o => [o, W_MODE[o] || o]), mode.state, 'select', S.mode)) : ''}
      ${S.target && st(S.target) ? crow('Måltemperatur', stepper(S.target, numVal(S.target), '°C', 0, 'number', S.target)) : ''}
      ${S.comfort && st(S.comfort) ? crow('Komfortgräns', stepper(S.comfort, numVal(S.comfort), '°C', 0, 'number', S.comfort)) : ''}`;
  }
  async function sendCtl(body, quiet) {
    try {
      const r = await fetch('api/control', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.statusText);
      if (!quiet) toast('Skickat till Home Assistant.');
      return true;
    } catch (e) { toast('Gick inte: ' + e.message); return false; }
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-ctl]'); if (!b || !b.closest('#dctl')) return;
    e.stopPropagation();
    const act = b.dataset.ctl, entity = b.dataset.entity || undefined, v = b.dataset.v;
    if (b.dataset.step) {
      // −/+ samlas ihop en kort stund så att flera tryck blir ett kommando
      const id = entity, climate = act === 'temperature' || act === 'ctemp';
      const step = climate ? (A(id, 'target_temp_step') || 0.5) : (A(id, 'step') || 1);
      const lo = climate ? (A(id, 'min_temp') ?? 10) : A(id, 'min'), hi = climate ? (A(id, 'max_temp') ?? 30) : A(id, 'max');
      const cur = pendingVal[id] != null ? pendingVal[id] : climate ? A(id, 'temperature') : num(id);
      if (cur == null) return;
      let nv = Math.round((cur + step * Number(b.dataset.step)) / step) * step;
      if (lo != null) nv = Math.max(lo, nv); if (hi != null) nv = Math.min(hi, nv);
      pendingVal[id] = +nv.toFixed(2); renderDrawerStats();
      clearTimeout(sendT[id]);
      sendT[id] = setTimeout(async () => { const val = pendingVal[id]; await sendCtl(act === 'ctemp' ? { action: 'climate_temp', entity: id, value: val } : climate ? { action: 'temperature', value: val } : { action: 'number', entity: id, value: val }); setTimeout(() => { delete pendingVal[id]; renderDrawerStats(); }, 4000); }, 800);
      return;
    }
    if (act === 'toggle') {
      if (entity === FX.unit && v === 'off' && !confirm('Stänga av FTX-aggregatet?')) return;
      sendCtl({ action: 'toggle', entity, value: v === 'on' });
    } else if (act === 'cmode') sendCtl({ action: 'climate_mode', entity, value: v });
    else if (act === 'select') sendCtl({ action: 'select', entity, value: v });
    else if (act === 'hvac_mode' || act === 'fan_mode') {
      if (act === 'hvac_mode' && v === 'off' && !confirm('Stänga av värmepumpen?')) return;
      sendCtl({ action: act, value: v });
    }
  }, true);

  async function openDrawer(id) {
    const d = DRAWERS[id]; if (!d) return;
    if (drawerOpen && drawerOpen !== id && DRAWERS[drawerOpen].close) DRAWERS[drawerOpen].close();
    drawerOpen = id;
    if (id === 'money') loadDevToday();
    $('drawer-eyebrow').textContent = d.eyebrow; $('drawer-title').textContent = d.title;
    $('drawer').classList.toggle('wide', !!d.wide);
    $('drawer').classList.toggle('framed', !!d.frame);
    $('drawer').classList.toggle('cams', d.cls === 'cams');
    $('drawer').classList.toggle('mcols', id === 'media' && !!(cfg.media && cfg.media.ma));
    if (d.frame) {
      $('drawer-stats').innerHTML = '';
      const cur = $('drawer-charts').querySelector('iframe');
      if (!cur || cur.dataset.src !== d.frame) $('drawer-charts').innerHTML = `<iframe class="dframe" data-src="${d.frame}" src="${d.frame}?embed=1" title="${esc(d.title)}"></iframe>`;
      $('drawer').classList.add('open'); $('drawer').setAttribute('aria-hidden', 'false'); $('scrim').hidden = false;
      return;
    }
    renderDrawerStats();
    $('drawer').classList.add('open'); $('drawer').setAttribute('aria-hidden', 'false'); $('scrim').hidden = false;
    const body = $('drawer-charts');
    const charts = d.charts().map(c => Array.isArray(c) ? { title: c[1], unit: c[4], div: c[3], series: [[c[0], c[1], c[2]]] } : c);
    lastCtl = ''; lastAfter = ''; lastRich = null;
    body.innerHTML = (d.ctl ? `<div id="dctl" class="dctl">${(lastCtl = d.ctl())}</div>` : '') + (d.extra ? d.extra() : '') + charts.map((c, i) => `<div class="dchart" id="dc${i}"><div class="eyebrow">${esc(c.title)} · ${hLabel(c.hours)}</div><div class="empty">Hämtar historik …</div></div>`).join('') +
      (d.after ? `<div id="dafter">${(lastAfter = d.after())}</div>` : '') + (d.note ? `<p class="dnote">${esc(d.note)}</p>` : '');
    if (d.open) d.open();
    fxDrawer();
    charts.forEach(async (c, i) => {
      const box = $('dc' + i);
      try {
        const res = await Promise.all(c.series.filter(x => x[0]).map(async ([eid, label, color, style]) => {
          const r = await fetch(`api/history?entity=${encodeURIComponent(eid)}&hours=${c.hours || 24}`, { cache: 'no-store' });
          if (!r.ok) throw new Error((await r.json()).error || r.statusText);
          return { label, color, style, points: (await r.json()).points };
        }));
        if (drawerOpen !== id || !box.isConnected) return;
        if (c.peak && res[0] && res[0].points.length) {
          const mid = new Date(); mid.setHours(0, 0, 0, 0);
          const todayPts = res[0].points.map(([t, v]) => [typeof t === 'string' ? Date.parse(t) : t, v]).filter(p => p[0] >= mid.getTime());
          if (todayPts.length) { const m = todayPts.reduce((a, p) => p[1] > a[1] ? p : a); solarPeak = { t: m[0], v: m[1] }; renderDrawerStats(); }
        }
        // Grafen ritas fram först när rutan tonat in klart (Patrik 2026-11-20)
        const bi = +box.style.getPropertyValue('--i') || 0, dd = Math.max(0, Math.round(bi * 60 + 140 + 320 - (performance.now() - fxOpenAt)));
        if (c.hours && id === 'temp1' && c.unit === '°C' && res[0]) { T1.pts = res[0].points; renderDrawerStats(); }
        box.outerHTML = (res.length > 1 ? chartMulti(`${c.title} · ${hLabel(c.hours)}`, res, c.div, c.unit)
          : chartBlock(`${c.title} · ${hLabel(c.hours)}`, res[0] && res[0].points, res[0] && res[0].color, c.div, c.unit)).replace('class="dchart"', `class="dchart" style="--dd:${dd}ms"`);
      } catch (e) { if (box.isConnected) box.querySelector('.empty').textContent = 'Kunde inte hämta historik (' + e.message + ').'; }
    });
  }
  function renderDrawerStats() {
    if (!drawerOpen) return;
    const d = DRAWERS[drawerOpen];
    if (d.frame) return;
    if (d.ctl && $('dctl')) { const h = d.ctl(); if (h !== lastCtl) { const sc = $('dctl').querySelector('.mbody'), top = sc ? sc.scrollTop : 0; $('dctl').innerHTML = h; lastCtl = h; const sc2 = $('dctl').querySelector('.mbody'); if (sc2 && top && !(sc2.dataset.tab !== (sc && sc.dataset.tab))) sc2.scrollTop = top; } }
    if (d.after && $('dafter')) { const h = d.after(); if (h !== lastAfter) { $('dafter').innerHTML = h; lastAfter = h; } }
    if (d.rich) {
      // Rita bara om när innehållet ändrats, och behåll sidledsscroll (t.ex. timprognosen)
      const h = d.rich(), el = $('drawer-stats');
      if (h === lastRich) return;
      const keep = [...el.querySelectorAll('[data-keepscroll]')].map(x => [x.dataset.keepscroll, x.scrollLeft]);
      el.innerHTML = h; lastRich = h;
      keep.forEach(([k, v]) => { const x = el.querySelector(`[data-keepscroll="${k}"]`); if (x) x.scrollLeft = v; });
      return;
    }
    lastRich = null; $('drawer-stats').innerHTML = `<div class="dstats">${d.stats().map(([k, v, u]) => `<div class="dstat"><span>${esc(k)}</span><b>${v}<small>${esc(u)}</small></b></div>`).join('')}</div>`;
  }
  function closeDrawer() {
    const wasFrame = drawerOpen && DRAWERS[drawerOpen] && DRAWERS[drawerOpen].frame;
    if (drawerOpen === 'alarm') clearCode();
    if (drawerOpen && DRAWERS[drawerOpen] && DRAWERS[drawerOpen].close) DRAWERS[drawerOpen].close();
    drawerOpen = null; $('drawer').classList.remove('open'); $('drawer').setAttribute('aria-hidden', 'true'); $('scrim').hidden = true;
    // Sidan i panelen stängs så att dess liveström inte ligger kvar
    if (wasFrame) setTimeout(() => { if (!drawerOpen) { $('drawer').classList.remove('framed'); $('drawer-charts').innerHTML = ''; } }, 320);
  }
  $('drawer-close').addEventListener('click', closeDrawer);
  window.addEventListener('message', e => {
    if (e.origin !== location.origin || !e.data || !e.data.obsOpen) return;
    const id = Object.keys(DRAWERS).find(k => DRAWERS[k].frame === e.data.obsOpen);
    if (id) openDrawer(id); else if (!document.body.classList.contains('kiosk')) location.href = e.data.href;
  });
  $('scrim').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });

  function chartBlock(title, points, color, div, unit, step) {
    if (!points || !points.length) return `<div class="dchart"><div class="eyebrow">${esc(title)}</div><div class="empty">Ingen historik.</div></div>`;
    const W = 440, H = 170, pl = 34, pr = 6, pt = 8, pb = 20;
    const pts = points.map(([t, v]) => [typeof t === 'string' ? Date.parse(t) : t, v / div]);
    const t0 = pts[0][0], t1 = pts[pts.length - 1][0];
    let lo = Math.min(...pts.map(p => p[1])), hi = Math.max(...pts.map(p => p[1]));
    if (lo > 0 && unit !== '°C' && unit !== '%') lo = 0;
    if (hi === lo) hi = lo + 1;
    const pad = (hi - lo) * .08; lo -= lo === 0 ? 0 : pad; hi += pad;
    const x = t => pl + (t1 === t0 ? 0 : (t - t0) / (t1 - t0)) * (W - pl - pr);
    const y = v => pt + (hi - v) / (hi - lo) * (H - pt - pb);
    let d = ''; pts.forEach(([t, v], i) => {
      if (step && i) d += `L${x(t).toFixed(1)},${y(pts[i - 1][1]).toFixed(1)}`;
      d += `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`;
    });
    let g = '';
    for (let i = 0; i <= 4; i++) {
      const v = lo + (hi - lo) * i / 4;
      g += `<line class="gl" x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${pl - 5}" y="${y(v) + 3}" text-anchor="end">${nf(v, Math.abs(hi - lo) < 5 ? 1 : 0)}</text>`;
    }
    if (lo < 0 && hi > 0) g += `<line class="zero" x1="${pl}" x2="${W - pr}" y1="${y(0)}" y2="${y(0)}"/>`;
    const span = t1 - t0, stepH = span > 30 * 3600e3 ? 12 : span > 8 * 3600e3 ? 4 : 1;
    const first = new Date(t0); first.setMinutes(0, 0, 0);
    for (let t = first.getTime() + 3600e3; t <= t1; t += 3600e3) {
      const hh = new Date(t).getHours(); if (hh % stepH) continue;
      g += `<text class="ax" x="${x(t)}" y="${H - 5}" text-anchor="middle">${String(hh).padStart(2, '0')}</text>`;
    }
    const base = y(Math.max(lo, 0));
    return `<div class="dchart"><div class="eyebrow">${esc(title)} <span style="float:right">${esc(unit)}</span></div>
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${g}
      <path class="ar" fill="${color}" d="${d}L${x(t1)},${base}L${x(t0)},${base}Z"/><path class="ln" pathLength="1" stroke="${color}" d="${d}"/></svg></div>`;
  }

  function chartMulti(title, series, div, unit) {
    const all = series.flatMap(sr => (sr.points || []).map(([t, v]) => [typeof t === 'string' ? Date.parse(t) : t, v / div]));
    if (!all.length) return `<div class="dchart"><div class="eyebrow">${esc(title)}</div><div class="empty">Ingen historik.</div></div>`;
    const W = 440, H = 170, pl = 34, pr = 6, pt = 8, pb = 20;
    const t0 = Math.min(...all.map(p => p[0])), t1 = Math.max(...all.map(p => p[0]));
    let lo = Math.min(0, ...all.map(p => p[1])), hi = Math.max(...all.map(p => p[1]));
    if (hi === lo) hi = lo + 1; hi += (hi - lo) * .08;
    const x = t => pl + (t1 === t0 ? 0 : (t - t0) / (t1 - t0)) * (W - pl - pr);
    const y = v => pt + (hi - v) / (hi - lo) * (H - pt - pb);
    let g = '';
    for (let i = 0; i <= 4; i++) { const v = lo + (hi - lo) * i / 4;
      g += `<line class="gl" x1="${pl}" x2="${W - pr}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${pl - 5}" y="${y(v) + 3}" text-anchor="end">${nf(v, hi - lo < 5 ? 1 : 0)}</text>`; }
    const first = new Date(t0); first.setMinutes(0, 0, 0);
    for (let t = first.getTime() + 3600e3; t <= t1; t += 3600e3) { const hh = new Date(t).getHours(); if (hh % 4) continue;
      g += `<text class="ax" x="${x(t)}" y="${H - 5}" text-anchor="middle">${String(hh).padStart(2, '0')}</text>`; }
    const paths = series.map((sr, k) => {
      const pts = (sr.points || []).map(([t, v]) => [typeof t === 'string' ? Date.parse(t) : t, v / div]);
      if (!pts.length) return '';
      const d = pts.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join('');
      const area = k === 0 ? `<path class="ar" fill="${sr.color}" d="${d}L${x(pts[pts.length - 1][0])},${y(0)}L${x(pts[0][0])},${y(0)}Z"/>` : '';
      return area + `<path class="ln${sr.style === 'dash' ? ' dash' : ''}"${sr.style === 'dash' ? '' : ' pathLength="1"'} stroke="${sr.color}" d="${d}"/>`;
    }).join('');
    const legend = series.map(sr => `<span><i style="background:${sr.color}"></i>${esc(sr.label)}</span>`).join('');
    return `<div class="dchart"><div class="eyebrow">${esc(title)} <span style="float:right">${esc(unit)}</span></div>
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${g}${paths}</svg><div class="legend">${legend}</div></div>`;
  }

  // ---------- Redigeringsläge ----------
  const pct = (e) => { const r = stage.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * 100, (e.clientY - r.top) / r.height * 100]; };
  const round = v => Math.round(v * 10) / 10;
  function startBoxDrag(e, id, el) {
    if (!editing) return;
    e.preventDefault(); el.setPointerCapture(e.pointerId);
    const r = stage.getBoundingClientRect();
    // I Energiraden och Fyra stora sparas platsen bara för den layouten
    const b = ownPos(id);
    const sx = e.clientX, sy = e.clientY, ox = b.x, oy = b.y;
    const move = ev => {
      b.x = round(ox + (ev.clientX - sx) / r.width * 100); b.y = round(oy + (ev.clientY - sy) / r.height * 100);
      el.style.left = b.x + '%'; el.style.top = b.y + '%'; el._dragged = true; drawWires(); placeSizeHandles();
    };
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
  }
  function dragHandle(h, onMove, onEnd) {
    h.addEventListener('pointerdown', e => {
      e.preventDefault(); e.stopPropagation(); h.setPointerCapture(e.pointerId);
      const move = ev => { const p = pct(ev).map(round); h.style.left = p[0] + '%'; h.style.top = p[1] + '%'; onMove(p); };
      const up = () => { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); onEnd && onEnd(); };
      h.addEventListener('pointermove', move); h.addEventListener('pointerup', up);
    });
  }
  function placeSizeHandles() {
    const sr = stage.getBoundingClientRect(); if (!sr.width) return;
    for (const h of handles.querySelectorAll('.h.size')) {
      const el = boxesEl.querySelector(`.box[data-id="${h.dataset.box}"]`); if (!el) continue;
      const r = el.getBoundingClientRect();
      h.style.left = ((r.right - sr.left) / sr.width * 100) + '%'; h.style.top = ((r.bottom - sr.top) / sr.height * 100) + '%';
    }
  }
  function buildHandles() {
    handles.innerHTML = '';
    if (!editing) return;
    const mk = (cls, p, title) => { const h = document.createElement('div'); h.className = 'h ' + cls; h.style.left = p[0] + '%'; h.style.top = p[1] + '%'; if (title) h.title = title; handles.appendChild(h); return h; };
    // Storlekshandtag i rutans nedre högra hörn: dra för att göra rutan mindre eller större
    for (const el of boxesEl.children) {
      if (el.hidden) continue;
      const id = el.dataset.id, h = mk('size', [0, 0], 'Dra för att ändra storlek på ' + (BOX[id] ? BOX[id].title : id) + ' (dubbelklicka för normal storlek)');
      h.dataset.box = id;
      h.addEventListener('pointerdown', e => {
        e.preventDefault(); e.stopPropagation(); h.setPointerCapture(e.pointerId);
        const b = ownPos(id), s0 = b.s || 1, w0 = el.getBoundingClientRect().width, sx = e.clientX, sy = e.clientY;
        const move = ev => {
          const dx = ev.clientX - sx, dy = (ev.clientY - sy) * 1.6, d = Math.abs(dx) > Math.abs(dy) ? dx : dy;
          const sN = Math.round(Math.max(0.55, Math.min(1.6, s0 * (w0 + d) / w0)) * 100) / 100;
          if (Math.abs(sN - 1) < 0.02) delete b.s; else b.s = sN;
          el.style.setProperty('--bs', b.s || 1); placeSizeHandles(); drawWires();
        };
        const up = () => { h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); };
        h.addEventListener('pointermove', move); h.addEventListener('pointerup', up);
      });
      h.addEventListener('dblclick', () => { const b = ownPos(id); delete b.s; el.style.setProperty('--bs', 1); placeSizeHandles(); drawWires(); });
    }
    requestAnimationFrame(placeSizeHandles);
    for (const [id, b] of Object.entries(layout.boxes)) {
      if (!b.anchor) continue;
      dragHandle(mk('anchor', b.anchor, 'Punkt för ' + (BOX[id] ? BOX[id].title : id)), p => { b.anchor = p; drawWires(); });
    }
    for (const m of (cfg.door && cfg.door.markers) || []) {
      const p = lockPos(m); if (!p) continue;
      dragHandle(mk('lockh', p, 'Låsikon ' + (m.name || m.entity)), q => { (layout.locks = layout.locks || {})[m.entity] = q; placeLocks(); });
    }
    for (const m of cfg.temp_pins || []) {
      const p = tempPos(m); if (!p) continue;
      dragHandle(mk('temph', p, 'Temperatur ' + m.name), q => { (layout.temps = layout.temps || {})[m.temp] = q; placeTemps(); });
    }
    for (const [id, hs] of Object.entries(layout.hotspots)) {
      const poly = hot.querySelector(`polygon[data-id="${id}"]`);
      const sync = () => poly.setAttribute('points', hs.points.map(q => q.join(',')).join(' '));
      hs.points.forEach((p, i) => {
        const h = mk('vtx', p, (HOT_TITLES[id] || id) + ' – dubbelklicka för att ta bort');
        dragHandle(h, q => { hs.points[i] = q; sync(); }, buildHandles);
        h.addEventListener('dblclick', () => { if (hs.points.length > 3) { hs.points.splice(i, 1); sync(); buildHandles(); } });
      });
      hs.points.forEach((p, i) => {
        const q = hs.points[(i + 1) % hs.points.length];
        const m = [round((p[0] + q[0]) / 2), round((p[1] + q[1]) / 2)];
        const h = mk('mid', m, 'Dra för att lägga till ett hörn');
        let added = false;
        dragHandle(h, np => { if (!added) { hs.points.splice(i + 1, 0, np); added = true; } else hs.points[i + 1] = np; sync(); }, buildHandles);
      });
    }
  }
  // Rubriken "Fastighet / status": flyttas i redigeringsläget, kan döljas
  // Kiosken har ingen rubrik på bilden (0.49.0 kraschade där utan den här kontrollen)
  const fhead = $('frame-head') || document.createElement('div'), frame = fhead.parentElement || document.body;
  function placeTitle() {
    if (!fhead.isConnected) return;
    const t = layout.title || {};
    const moved = t.x != null && t.y != null;
    fhead.classList.toggle('moved', moved);
    fhead.style.left = moved ? t.x + '%' : ''; fhead.style.top = moved ? t.y + '%' : '';
    fhead.classList.toggle('thide', !!t.hide);
    $('title-hide').textContent = t.hide ? 'Visa rubriken' : 'Dölj rubriken';
  }
  fhead.addEventListener('pointerdown', e => {
    if (!editing || e.target.closest('button')) return;
    e.preventDefault(); fhead.setPointerCapture(e.pointerId);
    const r = frame.getBoundingClientRect(), f = fhead.getBoundingClientRect();
    const t = layout.title = Object.assign({}, layout.title);
    const ox = (f.left - r.left) / r.width * 100, oy = (f.top - r.top) / r.height * 100, sx = e.clientX, sy = e.clientY;
    const lim = (v, max) => Math.max(0, Math.min(max, v));
    const move = ev => {
      t.x = round(lim(ox + (ev.clientX - sx) / r.width * 100, 100 - f.width / r.width * 100));
      t.y = round(lim(oy + (ev.clientY - sy) / r.height * 100, 100 - f.height / r.height * 100)); placeTitle();
    };
    const up = () => { fhead.removeEventListener('pointermove', move); fhead.removeEventListener('pointerup', up); };
    fhead.addEventListener('pointermove', move); fhead.addEventListener('pointerup', up);
  });
  if ($('title-hide')) $('title-hide').addEventListener('click', () => {
    const t = layout.title = Object.assign({}, layout.title);
    if (t.hide) delete t.hide; else t.hide = true; placeTitle();
  });
  function setEditing(on) {
    editing = on;
    document.body.classList.toggle('edit', on);
    $('edit-bar').hidden = !on;
    $('edit-btn').textContent = on ? 'Redigerar …' : 'Redigera layout';
    if (on) { delete layout.boxes.ev6.auto; saved = clone(layout); closeDrawer(); }
    buildHandles();
  }
  $('edit-btn').addEventListener('click', () => setEditing(!editing));
  $('edit-cancel').addEventListener('click', () => { layout = clone(saved); placeTitle(); buildHot(); placeBoxes(); placeLocks(); placeTemps(); setEditing(false); drawWires(); });
  $('edit-reset').addEventListener('click', () => { layout = clone(DEFAULT); delete layout.boxes.ev6.auto; placeTitle(); buildHot(); placeBoxes(); placeLocks(); placeTemps(); buildHandles(); drawWires(); toast('Standardlayouten är tillbaka. Tryck Spara för att behålla den.'); });
  $('edit-save').addEventListener('click', async () => {
    try {
      const r = await fetch('api/layout', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(layout) });
      if (!r.ok) throw new Error((await r.json()).error || r.statusText);
      setEditing(false); toast('Layouten är sparad.');
    } catch (e) { toast('Kunde inte spara: ' + e.message); }
  });

  // ---------- Klocka ----------
  function tick() {
    const d = new Date();
    $('clock').textContent = d.toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long' }) + ' · ' + d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
  }
  setInterval(tick, 20000); tick();

  // ---------- Person upptäckt: liten ruta med Birdseye ----------
  // Visas när någon av Frigates personsensorer slår till, och stängs en stund efter att alla gått tillbaka.
  // Bilden hämtas bara medan rutan syns och sidan inte är dold.
  const PA = { el: null, until: 0, gen: 0, ctrl: null, mute: 0, dismissed: null, names: [] };
  function personCheck() {
    const P = cfg && cfg.cameras && cfg.cameras.person_alert; if (!P || !P.camera) return;
    const on = (P.sensors || []).filter(x => (st(x.entity) || {}).state === 'on');
    const now = Date.now();
    if (on.length) { PA.until = now + (P.hold_seconds || 30) * 1000; PA.names = [...new Set(on.map(x => x.name))]; }
    // stängd ruta kommer bara tillbaka vid en ny upptäckt (en sensor som inte var på när den stängdes)
    if (!on.length && PA.until <= now) PA.dismissed = null;
    const fresh = !PA.dismissed || on.some(x => !PA.dismissed.has(x.entity));
    if (PA.dismissed && fresh && on.length) PA.dismissed = null;
    const want = PA.until > now && now > PA.mute && !PA.dismissed && drawerOpen !== 'cameras';
    if (want && !PA.el) personShow(P);
    else if (!want && PA.el) personHide();
    if (PA.el) { const n = PA.el.querySelector('.pa-who'); n.textContent = on.length ? 'Person: ' + PA.names.join(', ') : 'Senast: ' + PA.names.join(', '); PA.el.classList.toggle('live', !!on.length); }
  }
  setInterval(personCheck, 5000);
  function personShow(P) {
    const el = document.createElement('div'); el.className = 'pa'; el.setAttribute('role', 'status');
    el.innerHTML = `<div class="pa-img"><img alt="Birdseye"><span class="camwait">Hämtar bild …</span></div><div class="pa-bar"><i></i><span class="pa-who"></span>
      <button class="pa-btn" data-pa="mute" title="Visa inte på 15 min">Tysta</button><button class="pa-btn" data-pa="close" aria-label="Stäng">×</button></div>`;
    document.body.appendChild(el); PA.el = el;
    requestAnimationFrame(() => el.classList.add('in'));
    const gen = ++PA.gen; PA.ctrl = new AbortController();
    (async () => {
      const img = el.querySelector('img'), box = el.querySelector('.pa-img');
      while (gen === PA.gen) {
        const t0 = Date.now();
        if (!document.hidden) {
          try {
            const r = await fetch(`api/camera?entity=${encodeURIComponent(P.camera)}&w=640`, { cache: 'no-store', signal: PA.ctrl.signal });
            if (!r.ok) throw new Error(r.status);
            const u = URL.createObjectURL(await r.blob()), old = img.dataset.u;
            await new Promise(res => { img.onload = img.onerror = res; img.src = u; });
            img.dataset.u = u; if (old) URL.revokeObjectURL(old); box.classList.add('ok'); box.classList.remove('err');
          } catch (e) { if (e.name === 'AbortError') return; box.classList.add('err'); }
        }
        await new Promise(r => setTimeout(r, Math.max(200, (P.refresh_ms || 1000) - (Date.now() - t0))));
      }
    })();
  }
  function personHide() {
    PA.gen++; if (PA.ctrl) PA.ctrl.abort(); const el = PA.el; PA.el = null; if (!el) return;
    el.classList.remove('in'); setTimeout(() => { const i = el.querySelector('img'); if (i && i.dataset.u) URL.revokeObjectURL(i.dataset.u); el.remove(); }, 300);
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('.pa'); if (!b) return;
    const a = e.target.closest('[data-pa]');
    if (a && a.dataset.pa === 'mute') { PA.mute = Date.now() + 15 * 60000; personHide(); }
    else if (a) { const P = cfg.cameras.person_alert; PA.dismissed = new Set((P.sensors || []).filter(x => (st(x.entity) || {}).state === 'on').map(x => x.entity)); personHide(); }
    else { personHide(); openDrawer('cameras'); }
  });

  // kWh idag på en rad med ikon och liten förklaring under (köpt/sålt, förbrukat, producerat)
  const IO_SVG = { in: '<path d="M12 3v11M7 9l5 5 5-5M4 20h16"/>', out: '<path d="M12 15V4M7 9l5-5 5 5M4 20h16"/>',
    use: '<path d="M4 11l8-7 8 7M6 10v10h12V10"/><path d="M13 11l-3 4h4l-3 4"/>', sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>' };
  const ioRow = items => `<div class="bio">${items.map(([ic, v, label, cls], i) => `<span class="${cls}" title="${esc(label)} idag"><em>${esc(label)}</em><span class="bion"><svg viewBox="0 0 24 24" aria-hidden="true">${IO_SVG[ic]}</svg><b>${nf(v)}</b>${i === items.length - 1 ? '<small>kWh</small>' : ''}</span></span>`).join('')}</div>`;
  // ---------- Data ----------
  let queued = false;
  function refresh() {
    if (queued) return; queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const live = connected && [cfg.solar, cfg.load, cfg.grid].every(id => states[id] && !['unknown', 'unavailable'].includes(states[id].state));
      $('badge').className = 'badge ' + (live ? 'live' : 'stale');
      $('badge').lastElementChild.textContent = live ? 'Live · Home Assistant' : 'Väntar på data';
      renderBoxes(); applyLight(); pvFx();
      if (drawerOpen) renderDrawerStats();
      personCheck();
    });
  }

  async function start() {
    const [c, l] = await Promise.all([
      fetch('api/house', { cache: 'no-store' }).then(r => r.json()),
      fetch('api/layout', { cache: 'no-store' }).then(r => r.json()).catch(() => ({})),
      fetch('api/ftx', { cache: 'no-store' }).then(r => r.ok ? r.json() : {}).catch(() => ({})),
      fetch('api/heatpump', { cache: 'no-store' }).then(r => r.ok ? r.json() : {}).catch(() => ({})),
      fetch('api/water', { cache: 'no-store' }).then(r => r.ok ? r.json() : {}).catch(() => ({})),
      fetch('api/charger', { cache: 'no-store' }).then(r => r.ok ? r.json() : {}).catch(() => ({})),
      fetch('api/car', { cache: 'no-store' }).then(r => r.ok ? r.json() : {}).catch(() => ({})),
      fetch('api/radiators', { cache: 'no-store' }).then(r => r.ok ? r.json() : {}).catch(() => ({})),
    ]).then(([a, b, f, h, w, ch, car, rad]) => { FX = f || {}; HPC = h || {}; WC = w || {}; CHC = ch || {}; CARC = car || {}; RADC = rad || {}; return [a, b]; });
    cfg = c;
    if (cfg.title) $('title').textContent = cfg.title;
    if (cfg.subtitle) $('subtitle').textContent = cfg.subtitle;
    // Sparad layout ovanpå standarden (nya rutor får standardläge)
    const OLD_ANCHOR = { ladd: [81.5, 51] }; // gamla standardpunkter som flyttats, byts bara om de inte dragits för hand
    for (const [id, b] of Object.entries(l.boxes || {})) if (layout.boxes[id]) {
      const old = OLD_ANCHOR[id], def = layout.boxes[id].anchor;
      Object.assign(layout.boxes[id], b); if (!b.auto) delete layout.boxes[id].auto;
      if (old && b.anchor && b.anchor[0] === old[0] && b.anchor[1] === old[1]) layout.boxes[id].anchor = def;
    }
    // Sparade ytor från före 0.34 hade hus, uterum och garage var för sig: då gäller den nya sammanslagna husytan
    const oldHot = l.hotspots && (l.hotspots.veranda || l.hotspots.garage);
    for (const [id, h] of Object.entries(l.hotspots || {})) if (layout.hotspots[id] && h.points && !(oldHot && id === 'house')) layout.hotspots[id].points = h.points;
    if (l.locks && typeof l.locks === 'object') layout.locks = l.locks;
    if (l.temps && typeof l.temps === 'object') layout.temps = l.temps;
    if (l.title && typeof l.title === 'object') layout.title = l.title;
    if (l.views && typeof l.views === 'object') layout.views = l.views;
    placeTitle();
    applyFx();
    if (fxOn()) { document.body.classList.add('fxboot'); setTimeout(() => document.body.classList.remove('fxboot'), 2600); }
    buildBoxes(); buildHot(); refresh();
    loadMoney(); setInterval(loadMoney, 10 * 60 * 1000);
    loadSettings(); setInterval(loadSettings, 60 * 1000);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') loadSettings(); });

    const es = new EventSource('api/stream');
    es.addEventListener('snapshot', e => { const d = JSON.parse(e.data); states = d.states; connected = d.connected; refresh(); });
    es.addEventListener('state', e => { const s = JSON.parse(e.data); states[s.entity_id] = s; refresh(); });
    es.onerror = () => { connected = false; refresh(); };
  }
  new ResizeObserver(() => drawWires()).observe(stage);
  window.addEventListener('resize', () => { fitBoxes(); drawWires(); });
  setInterval(() => { if (!drawerOpen) renderBoxes(); }, 60000); // flytta "nu"-markören i elpriset
  start().catch(e => toast('Kunde inte starta: ' + e.message));
  console.info('observatory house view', VERSION);
})();
