/*
 * EV charging year card 0.1.0
 *
 * How much the car charged this year: at home from the grid, at home on solar surplus, and away.
 * Home energy comes from the charger's meter, solar from hourly surplus (what the house exported or
 * would have exported), away from rises in the car's battery level that the home charger did not cause.
 * The same file is used by the observatory site: its server imports the calculation (EvChargingYear)
 * and the page passes the finished result in through `url`.
 *
 *   type: custom:ev-charging-year-card
 *   title: Laddning i år        # optional
 *   plain: true                 # no card background (inside a tab-card)
 *   first_year: 2026            # first year with complete data
 *   price_extra: 0.856          # grid fee and tax added per kWh
 *   entities: { charger: sensor.x, ... }   # optional, see DEFAULTS
 */
(() => {
  const VERSION = "0.1.0";
  const HOUR = 3600000, DAY = 86400000, TZ = "Europe/Stockholm";
  const DEFAULTS = {
    first_year: 2026, price_extra: 0.856, battery_kwh: 77.4,
    kwh_per_pct: 0.827,         // energy from the charger per battery percent, measured over 76 home sessions
    min_pct: 4,                 // smaller unexplained rises are noise
    entities: {
      charger: "sensor.go_echarger_404702_total_energy_charged",
      pv: "sensor.growatt_tl_x_xh_tl3_xh_pv_energy",
      grid_in: "sensor.growatt_tl_x_xh_tl3_xh_grid_energy_in",
      grid_out: "sensor.growatt_tl_x_xh_tl3_xh_grid_energy_out",
      soc: "sensor.ev6_ev_battery_level",
      price: "sensor.tibber_elpris",
      odometer: "sensor.ev6_odometer",
      consumption: "sensor.ev6_average_energy_consumption",
      away_log: "calendar.ev6_laddning_borta",
    },
  };

  // ==================================================================== calculation

  const dtf = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const local = (t) => { const p = {}; for (const x of dtf.formatToParts(t)) p[x.type] = x.value; return p; };
  const offset = (t) => { const p = local(t); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(t / 1000) * 1000; };
  const monthStart = (y, m) => { const g = Date.UTC(y, m, 1); return g - offset(g - offset(g)); };
  const dayKey = (t) => { const p = local(t); return `${p.year}-${p.month}-${p.day}`; };
  const monthKey = (y, m) => `${y}-${String(m + 1).padStart(2, "0")}`;
  const ms = (v) => (typeof v === "number" ? v : Date.parse(v));
  const mergeConfig = (c = {}) => ({ ...DEFAULTS, ...c, entities: { ...DEFAULTS.entities, ...(c.entities || {}) } });

  // stats(ids, start, end, period, types) -> { id: rows }, as recorder/statistics_during_period gives them
  async function month(cfg, stats, y, m, now = Date.now()) {
    const E = cfg.entities, a = monthStart(y, m), b = Math.min(m === 11 ? monthStart(y + 1, 0) : monthStart(y, m + 1), now);
    const from = a - 3 * DAY, to = Math.min(b + DAY, now);
    const [en, lv, dy] = await Promise.all([
      stats([E.charger, E.pv, E.grid_in, E.grid_out], from, to, "hour", ["change"]),
      stats([E.soc, E.price], from, to, "hour", ["mean", "min", "max"]),
      stats([E.odometer, E.consumption], a, b, "day", ["change", "mean"]),
    ]);
    const map = (src, id, k) => new Map((src[id] || []).filter((r) => Number.isFinite(r[k])).map((r) => [ms(r.start), r[k]]));
    const car = map(en, E.charger, "change"), pv = map(en, E.pv, "change"), gi = map(en, E.grid_in, "change"), go = map(en, E.grid_out, "change"), pr = map(lv, E.price, "mean");
    const r = { key: monthKey(y, m), home: 0, solar: 0, cost: 0, saved: 0, night: 0, away: 0, away_n: 0, km: 0, used: 0, days: 0, best_day: null, best_sun: null };
    const days = new Map(), num = (x) => x || 0;
    let price = pr.size ? pr.values().next().value : 0;
    for (const t of [...car.keys()].sort((p, q) => p - q)) {
      if (pr.has(t)) price = pr.get(t);
      if (t < a || t >= b) continue;
      const k = Math.max(0, car.get(t));
      if (!k) continue;
      const own = Math.max(0, num(pv.get(t)) - num(go.get(t)));                       // solar used in the house
      const sun = Math.min(Math.max(0, k - num(gi.get(t))), own);                     // the house first, then the car
      r.home += k; r.solar += sun;
      r.cost += (k - sun) * (price + cfg.price_extra); r.saved += sun * (price + cfg.price_extra);
      const h = +local(t).hour; if (h >= 22 || h < 6) r.night += k;
      const d = dayKey(t), o = days.get(d) || [0, 0]; o[0] += k; o[1] += sun; days.set(d, o);
    }
    for (const [d, [k, s]] of days) {
      if (k >= 0.5) r.days++;
      if (!r.best_day || k > r.best_day[1]) r.best_day = [d, k];
      if (s > 0.5 && (!r.best_sun || s > r.best_sun[1])) r.best_sun = [d, s];
    }
    // Away: battery level rises minus what the home charger delivered since the last session.
    const pts = (lv[E.soc] || []).filter((x) => Number.isFinite(x.mean)).map((x) => ({ t: ms(x.start), v: x.mean, lo: x.min ?? x.mean, hi: x.max ?? x.mean })).sort((p, q) => p.t - q.t);
    const eps = []; let cur = null;
    const chg = pts.length ? [pts[0].t] : [];
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1], q = pts[i];
      if (Math.abs(p.v - q.v) > 0.05) chg.push(q.t);
      if (q.v - p.v <= 0.2) continue;
      if (cur && p.t - cur.b.t <= 3 * HOUR) cur.b = q; else eps.push(cur = { a: p, b: q });
    }
    let prev = pts.length ? pts[0].t : 0;
    for (const e of eps) {
      const last = chg.filter((t) => t <= e.a.t).pop() ?? e.a.t, st = Math.max(last - HOUR, prev);
      let k = 0; for (const [t, v] of car) if (t > st && t <= e.b.t) k += Math.max(0, v);
      prev = e.b.t;
      const x = e.b.hi - e.a.lo - k / cfg.kwh_per_pct;
      if (x > cfg.min_pct && e.a.t >= a && e.a.t < b) { r.away += x * cfg.kwh_per_pct; r.away_n++; }
    }
    // The car's own consumption: the average is over 30 days back, so the month's last value fits it best.
    r.km = (dy[E.odometer] || []).reduce((s, x) => s + Math.max(0, num(x.change)), 0);
    const av = (dy[E.consumption] || []).map((x) => x.mean).filter(Number.isFinite).pop();
    if (av) r.used = r.km * av / 1000;
    for (const k of Object.keys(r)) if (typeof r[k] === "number") r[k] = Math.round(r[k] * 1000) / 1000;
    return r;
  }

  // Finished months never change, so they are kept in `cache` ({ get(key), set(key, value) }).
  async function year(cfg, stats, y, cache, onMonth, now = Date.now()) {
    const out = [];
    for (let m = 0; m < 12 && monthStart(y, m) < now; m++) {
      const key = monthKey(y, m), end = m === 11 ? monthStart(y + 1, 0) : monthStart(y, m + 1);
      let r = cache.get(key);
      if (!r) { r = await month(cfg, stats, y, m, now); if (now > end + 2 * DAY) cache.set(key, r); }
      out.push(r);
      if (onMonth) onMonth(out);
    }
    return out;
  }

  // Calendar events ("Plats: ca 15 kWh") -> [{ name, n, kwh }]
  function places(events) {
    const by = new Map();
    for (const e of events || []) {
      const x = /^(.*?)(?::\s*ca\s*([\d.,]+)\s*kWh)?$/.exec(String(e.summary || "").trim());
      const name = (x && x[1]) || "Okänd plats", o = by.get(name) || { name, n: 0, kwh: 0 };
      o.n++; o.kwh += x && x[2] ? parseFloat(x[2].replace(",", ".")) : 0; by.set(name, o);
    }
    return [...by.values()].sort((p, q) => q.n - p.n || q.kwh - p.kwh);
  }

  globalThis.EvChargingYear = { VERSION, DEFAULTS, mergeConfig, monthStart, month, year, places };
  if (typeof customElements === "undefined" || customElements.get("ev-charging-year-card")) return;

  // ==================================================================== card

  const C = { grid: "#338ced", sun: "#d28e05", away: "#9887ef" };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const nf = (v, d = 0) => (v || 0).toLocaleString("sv-SE", { minimumFractionDigits: d, maximumFractionDigits: d });
  const r10 = (v) => Math.round(v / 10) * 10;
  const mName = (key, long) => new Date(`${key}-15T12:00:00Z`).toLocaleDateString("sv-SE", { month: long ? "long" : "short", timeZone: TZ }).replace(".", "");
  const dName = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("sv-SE", { day: "numeric", month: "long", timeZone: TZ });
  const thisYear = () => +local(Date.now()).year;
  const CHEV = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7.41 8.58 12 13.17l4.59-4.59L18 10l-6 6-6-6z"/></svg>';

  const STYLE = `
    :host { display: block; }
    * { box-sizing: border-box; }
    ha-card { display: block; position: relative; padding: 16px 16px 0; overflow: hidden;
      --t: var(--primary-text-color, #e6e6e6); --d: var(--secondary-text-color, #9aa0a6);
      --l: color-mix(in srgb, var(--t) 13%, transparent); --s: color-mix(in srgb, var(--t) 6%, transparent);
      color: var(--t); font-variant-numeric: tabular-nums; }
    ha-card.plain { background: none; border: 0; box-shadow: none; padding: 4px 4px 0; }
    button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; -webkit-tap-highlight-color: transparent; }
    button:focus-visible { outline: 2px solid var(--t); outline-offset: 1px; }
    .title { font-size: 16px; margin-bottom: 8px; }
    .top { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
    .big { font-size: 40px; font-weight: 300; line-height: 1; } .big small { font-size: 16px; font-weight: 400; margin-left: 5px; color: var(--d); }
    .cap { margin-top: 6px; font-size: 13px; color: var(--d); }
    .nav { display: flex; align-items: center; font-size: 14px; }
    .nav button { width: 36px; height: 36px; display: grid; place-items: center; border-radius: 50%; } .nav button:hover { background: var(--s); }
    .nav button:disabled { opacity: .25; cursor: default; background: none; } .nav svg { width: 20px; height: 20px; }
    .prev svg { transform: rotate(90deg); } .next svg { transform: rotate(-90deg); }
    .split { display: flex; gap: 2px; height: 10px; margin: 14px 0 10px; } .split i { display: block; border-radius: 4px; min-width: 3px; }
    .parts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
    .part span { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--d); } .part i, .tip i { flex: none; width: 9px; height: 9px; border-radius: 3px; }
    .part b { display: block; margin-top: 2px; font-size: 18px; font-weight: 400; } .part b small { font-size: 12px; color: var(--d); margin-left: 3px; }
    .stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-top: 14px; }
    .stat { padding: 9px 10px; border-radius: 10px; background: var(--s); min-width: 0; }
    .stat span { display: block; font-size: 12px; color: var(--d); } .stat b { display: block; margin-top: 3px; font-size: 18px; font-weight: 400; } .stat b small { font-size: 12px; color: var(--d); margin-left: 3px; }
    .plot { position: relative; margin-top: 16px; } .plot svg { display: block; width: 100%; overflow: visible; }
    .plot text { font: inherit; font-size: 11px; fill: var(--d); } .gl { stroke: var(--l); shape-rendering: crispEdges; }
    .hit { fill: transparent; } .hit.on { fill: var(--s); }
    .tip { position: absolute; top: 0; z-index: 2; padding: 8px 10px; border-radius: 8px; pointer-events: none; font-size: 12px; white-space: nowrap;
      background: var(--ha-card-background, var(--card-background-color, #1c1c1c)); border: 1px solid var(--l); box-shadow: 0 4px 14px rgba(0,0,0,.35); }
    .tip div { display: flex; align-items: center; gap: 6px; margin-top: 3px; } .tip div b { margin-left: auto; padding-left: 12px; font-weight: 500; }
    .msg { padding: 28px 0; font-size: 13px; color: var(--d); text-align: center; } .load { margin-top: 8px; font-size: 12px; color: var(--d); }
    .fold { display: flex; align-items: center; justify-content: center; gap: 4px; width: calc(100% + 32px); margin: 12px -16px 0; padding: 8px 16px 9px; border-top: 1px solid var(--l); color: var(--d); font-size: 13px; }
    ha-card.plain .fold { width: calc(100% + 8px); margin: 12px -4px 0; }
    .fold:hover { color: var(--t); } .fold svg { width: 16px; height: 16px; } .fold[aria-expanded="true"] svg { transform: rotate(180deg); }
    .more { margin-top: 14px; font-size: 13px; }
    .facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 0 28px; }
    .f { display: flex; justify-content: space-between; gap: 12px; padding: 6px 0; border-top: 1px solid var(--l); } .f span { color: var(--d); } .f b { font-weight: 400; text-align: right; }
    .scroll { overflow-x: auto; margin-top: 16px; } table { width: 100%; border-collapse: collapse; }
    th, td { padding: 5px 0 5px 8px; text-align: right; white-space: nowrap; font-weight: 400; } th { font-size: 11px; color: var(--d); }
    th:first-child, td:first-child { text-align: left; padding-left: 0; } td { border-top: 1px solid var(--l); } tr.sum td { font-weight: 500; }
    .note { margin: 12px 0 0; font-size: 11px; line-height: 1.45; color: var(--d); }
    @container (max-width: 440px) { .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    .wrap { container-type: inline-size; }
  `;

  class EvChargingYearCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._year = thisYear(); this._open = false; this._data = {}; this._w = 0;
      this.shadowRoot.addEventListener("click", (e) => {
        const a = e.target.closest("[data-a]")?.dataset.a;
        if (a === "prev" || a === "next") { this._year += a === "prev" ? -1 : 1; this._draw(); this._load(); }
        if (a === "fold") { this._open = !this._open; this._draw(); }
      });
      this._ro = new ResizeObserver((en) => {
        const w = Math.round(en[0].contentRect.width);
        if (w && w !== this._w) { this._w = w; this._draw(); this._load(); }
      });
    }
    static getStubConfig() { return {}; }
    setConfig(config) {
      this._c = mergeConfig(config);
      this._data = {};
      this.shadowRoot.innerHTML = `<style>${STYLE}</style><ha-card class="${this._c.plain ? "plain" : ""}">${this._c.title ? `<div class="title">${esc(this._c.title)}</div>` : ""}<div class="wrap"></div>
        <button class="fold" data-a="fold"><span></span>${CHEV}</button></ha-card>`;
      this._root = this.shadowRoot.querySelector("ha-card");
      if (this.isConnected) this._ro.observe(this._root.querySelector(".wrap"));
      this._draw(); this._load();
    }
    set hass(h) { this._hass = h; this._load(); }
    getCardSize() { return 7; }
    getGridOptions() { return { columns: 12, min_columns: 6 }; }
    connectedCallback() {
      this._timer = setInterval(() => this._load(), 60000);
      if (this._root) this._ro.observe(this._root.querySelector(".wrap"));
    }
    disconnectedCallback() { clearInterval(this._timer); this._ro.disconnect(); }

    // Runs only while the card is visible (a hidden tab has no width).
    async _load() {
      if (!this._c || !this._w || !this.isConnected || document.hidden || this._busy || (!this._hass && !this._c.url)) return;
      const y = this._year, old = this._data[y];
      if (old && Date.now() - old.at < (old.error ? 60000 : 30 * 60000)) return;
      this._busy = true;
      try {
        let d;
        if (this._c.url) {
          const r = await fetch(`${this._c.url}?year=${y}`, { cache: "no-store" });
          d = await r.json();
          if (!r.ok) throw new Error(d.error || r.statusText);
        } else {
          const stats = (ids, a, b, period, types) => this._hass.callWS({ type: "recorder/statistics_during_period", start_time: new Date(a).toISOString(), end_time: new Date(b).toISOString(), statistic_ids: ids, period, types, units: { energy: "kWh", distance: "km" } });
          const months = await year(this._c, stats, y, this._store(), (m) => { if (!old) { this._data[y] = { months: m, at: 0, loading: true }; this._draw(); } });
          d = { months, places: await this._places(y) };
        }
        this._data[y] = { ...d, at: Date.now() };
      } catch (e) {
        console.warn("ev-charging-year-card", e);
        this._data[y] = { ...(old || {}), at: Date.now(), error: e?.message || e?.code || String(e) };
      }
      this._busy = false;
      this._draw();
      if (y !== this._year) this._load();
    }
    _store() {
      const p = `ev-charging-year:1:${JSON.stringify([this._c.entities, this._c.price_extra, this._c.kwh_per_pct, this._c.min_pct]).split("").reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)}:`;
      return {
        get: (k) => { try { return JSON.parse(localStorage.getItem(p + k)); } catch (e) { return null; } },
        set: (k, v) => { try { localStorage.setItem(p + k, JSON.stringify(v)); } catch (e) { /* no storage: calculated again next time */ } },
      };
    }
    async _places(y) {
      const id = this._c.entities.away_log;
      if (!id || !this._hass.states[id]) return [];
      try {
        const q = new URLSearchParams({ start: new Date(monthStart(y, 0)).toISOString(), end: new Date(monthStart(y + 1, 0)).toISOString() });
        return places(await this._hass.callApi("GET", `calendars/${id}?${q}`));
      } catch (e) { return []; }
    }

    _draw() {
      if (!this._root) return;
      const D = this._data[this._year], wrap = this._root.querySelector(".wrap"), fold = this._root.querySelector(".fold");
      const now = thisYear(), first = Math.min(this._c.first_year, now);
      const nav = now > first ? `<div class="nav"><button class="prev" data-a="prev" aria-label="Föregående år" ${this._year <= first ? "disabled" : ""}>${CHEV}</button><span>${this._year}</span><button class="next" data-a="next" aria-label="Nästa år" ${this._year >= now ? "disabled" : ""}>${CHEV}</button></div>` : "";
      const M = D?.months || [];
      fold.hidden = !M.length; fold.style.display = M.length ? "" : "none";
      fold.setAttribute("aria-expanded", String(this._open));
      fold.querySelector("span").textContent = this._open ? "Visa mindre" : "Visa mer";
      if (!M.length) { wrap.innerHTML = `<div class="top"><span></span>${nav}</div><div class="msg">${D?.error ? `Kunde inte räkna ut laddningen: ${esc(D.error)}` : "Räknar ut årets laddning…"}</div>`; return; }
      const sum = (k) => M.reduce((s, m) => s + (m[k] || 0), 0);
      const T = { home: sum("home"), solar: sum("solar"), away: sum("away"), n: sum("away_n"), km: sum("km"), used: sum("used"), cost: sum("cost"), saved: sum("saved"), night: sum("night"), days: sum("days") };
      T.grid = T.home - T.solar; T.all = T.home + T.away; this._T = T; this._M = M;
      const per = T.km && T.used ? T.used / T.km : null, intoBattery = this._c.battery_kwh / 100 / this._c.kwh_per_pct;
      const sunKm = per ? T.solar * intoBattery / per : null;
      const part = (c, l, v, ca) => `<div class="part"><span><i style="background:${c}"></i>${l}</span><b>${ca ? "ca " : ""}${nf(ca ? r10(v) : v)}<small>kWh</small></b></div>`;
      const stat = (l, v, u) => `<div class="stat"><span>${l}</span><b>${v}${u ? `<small>${u}</small>` : ""}</b></div>`;
      wrap.innerHTML = `<div class="top"><div><div class="big">${nf(r10(T.all))}<small>kWh</small></div><div class="cap">laddat ${this._year === now ? "i år" : this._year}, hemma och borta</div></div>${nav}</div>
        <div class="split" role="img" aria-label="Elnät hemma ${nf(T.grid)}, solel hemma ${nf(T.solar)}, borta ${nf(T.away)} kWh">${[[C.grid, T.grid], [C.sun, T.solar], [C.away, T.away]].filter((x) => x[1] > 0).map(([c, v]) => `<i style="background:${c};flex:${v.toFixed(1)} 1 0"></i>`).join("")}</div>
        <div class="parts">${part(C.grid, "Elnät hemma", T.grid)}${part(C.sun, "Solel hemma", T.solar)}${part(C.away, "Borta", T.away, true)}</div>
        <div class="stats">${stat("Sol i hemmaladdningen", T.home ? nf(T.solar / T.home * 100) : "–", "%")}${stat("Körda mil på solel", sunKm === null ? "–" : `ca ${nf(r10(sunKm / 10))}`, "mil")}${stat("Laddningar borta", `ca ${nf(T.n)}`, "st")}${stat("Köpt el hemma", `ca ${nf(r10(T.cost))}`, "kr")}</div>
        <div class="plot">${this._plot(M)}<div class="tip" hidden></div></div>
        ${D.loading ? `<div class="load">Räknar ut ${M.length} av ${this._year === now ? +local(Date.now()).month : 12} månader…</div>` : ""}
        ${this._open ? this._more(M, T, per, D.places || []) : ""}`;
      this._hover();
    }

    _plot(M) {
      const w = this._w || 400, H = 150, L = 32, top = 6, bot = 20, pw = w - L, n = 12, band = pw / n, bw = Math.min(24, band * 0.62);
      const peak = Math.max(10, ...M.map((m) => m.home + m.away)), step = [10, 25, 50, 100, 200, 250, 500, 1000].find((s) => peak / s <= 4) || 1000, hi = Math.ceil(peak / step) * step;
      const y = (v) => top + (1 - v / hi) * (H - top - bot);
      let g = "";
      for (let v = 0; v <= hi; v += step) g += `<line class="gl" x1="${L}" x2="${w}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/><text x="${L - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${nf(v)}</text>`;
      for (let i = 0; i < n; i++) {
        const key = monthKey(this._year, i), m = M[i], cx = L + band * (i + 0.5), x = cx - bw / 2;
        g += `<text x="${cx.toFixed(1)}" y="${H - 4}" text-anchor="middle">${band < 30 ? mName(key)[0].toUpperCase() : mName(key)}</text>`;
        if (!m) continue;
        const seg = [[C.grid, m.home - m.solar], [C.sun, m.solar], [C.away, m.away]].filter((s) => s[1] / hi * (H - top - bot) >= 1);
        let base = 0;
        seg.forEach(([c, v], j) => {
          const y0 = y(base) - (j ? 2 : 0), y1 = Math.min(y(base + v), y0 - 1), r = j === seg.length - 1 ? Math.min(4, y0 - y1) : 0;
          g += `<path fill="${c}" d="M${x.toFixed(1)} ${y0.toFixed(1)}V${(y1 + r).toFixed(1)}q0 ${-r} ${r} ${-r}h${(bw - 2 * r).toFixed(1)}q${r} 0 ${r} ${r}V${y0.toFixed(1)}Z"/>`;
          base += v;
        });
        g += `<rect class="hit" data-i="${i}" x="${(L + band * i).toFixed(1)}" y="0" width="${band.toFixed(1)}" height="${H}"/>`;
      }
      return `<svg height="${H}" viewBox="0 0 ${w} ${H}" role="img" aria-label="Laddat per månad i kWh">${g}</svg>`;
    }

    _hover() {
      const plot = this._root.querySelector(".plot"), tip = plot.querySelector(".tip");
      const show = (e) => {
        const r = e.target.closest?.(".hit");
        plot.querySelectorAll(".hit.on").forEach((x) => x.classList.remove("on"));
        if (!r) { tip.hidden = true; return; }
        r.classList.add("on");
        const m = this._M[+r.dataset.i], row = (c, l, v) => `<div><i style="background:${c}"></i>${l}<b>${v} kWh</b></div>`;
        tip.innerHTML = `${mName(m.key, true)}${row(C.grid, "Elnät hemma", nf(m.home - m.solar))}${row(C.sun, "Solel hemma", nf(m.solar))}${row(C.away, "Borta", `ca ${nf(m.away)}`)}`;
        tip.hidden = false;
        const x = +r.getAttribute("x") + r.getAttribute("width") / 2;
        tip.style.left = `${Math.max(0, Math.min(plot.clientWidth - tip.offsetWidth, x < plot.clientWidth / 2 ? x + 18 : x - tip.offsetWidth - 18))}px`;
      };
      plot.addEventListener("pointerdown", show); plot.addEventListener("pointermove", show); plot.addEventListener("pointerleave", () => show({ target: plot }));
    }

    _more(M, T, per, P) {
      const best = (f) => M.reduce((p, m) => (f(m) > (p ? f(p) : 0) ? m : p), null);
      const sunM = best((m) => m.solar), shareM = best((m) => (m.home > 20 ? m.solar / m.home : 0)), awayM = best((m) => m.away);
      const day = (k) => M.map((m) => m[k]).filter(Boolean).sort((a, b) => b[1] - a[1])[0];
      const bd = day("best_day"), bs = day("best_sun"), F = [], f = (l, v) => F.push(`<div class="f"><span>${l}</span><b>${v}</b></div>`);
      f("Laddat hemma totalt", `${nf(T.home)} kWh`);
      if (sunM) f("Bästa solmånaden", `${mName(sunM.key, true)}, ${nf(sunM.solar)} kWh`);
      if (shareM) f("Högst andel sol", `${mName(shareM.key, true)}, ${nf(shareM.solar / shareM.home * 100)} %`);
      if (bs) f("Bästa soldagen", `${dName(bs[0])}, ${nf(bs[1])} kWh`);
      if (bd) f("Största laddningsdagen hemma", `${dName(bd[0])}, ${nf(bd[1])} kWh`);
      if (T.saved >= 1) f("Solelen hade kostat att köpa", `ca ${nf(r10(T.saved))} kr`);
      if (T.grid > 1) f("Snittpris köpt el", `${nf(T.cost / T.grid, 2)} kr/kWh`);
      if (T.home) f("Laddat på natten (22–06)", `${nf(T.night / T.home * 100)} %`);
      f("Dagar med laddning hemma", nf(T.days));
      if (awayM) f("Mest borta", `${mName(awayM.key, true)}, ca ${nf(awayM.away)} kWh`);
      f("Motsvarar fulla batterier", `ca ${nf(T.all / (this._c.kwh_per_pct * 100))} st`);
      if (per) f("Bilen har förbrukat", `ca ${nf(r10(T.used))} kWh på ${nf(T.km / 10)} mil`);
      for (const p of P.slice(0, 5)) f(`Laddat på ${esc(p.name)}`, `${p.n} ${p.n === 1 ? "gång" : "gånger"}, ca ${nf(p.kwh)} kWh`);
      const row = (l, m, c = "") => `<tr class="${c}"><td>${l}</td><td>${nf(m.home - m.solar)}</td><td>${nf(m.solar)}</td><td>${nf(m.away)}</td><td>${nf(m.home + m.away)}</td></tr>`;
      return `<div class="more"><div class="facts">${F.join("")}</div>
        <div class="scroll"><table><thead><tr><th>kWh</th><th>Elnät</th><th>Solel</th><th>Borta, ca</th><th>Totalt</th></tr></thead><tbody>${M.map((m) => row(mName(m.key, true), m)).join("")}${row("Totalt", T, "sum")}</tbody></table></div>
        <p class="note">Hemma kommer från laddboxens mätare. Solel är överskottet timme för timme, när huset fått sitt först. Borta är uppskattat från hur mycket batterinivån stigit utan att laddboxen var igång. Priset är timpriset plus ${nf(this._c.price_extra * 100, 1)} öre i nätavgift och skatt. Platser loggas sedan den 18 december 2026.</p></div>`;
    }
  }
  customElements.define("ev-charging-year-card", EvChargingYearCard);
  (window.customCards = window.customCards || []).push({ type: "ev-charging-year-card", name: "EV charging year", description: "Årets laddning: elnät, solel och borta" });
  console.info(`%c EV-CHARGING-YEAR-CARD %c ${VERSION} `, "background:#338ced;color:#fff", "");
})();
