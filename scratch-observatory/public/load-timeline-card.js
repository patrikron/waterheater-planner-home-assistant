/*
 * Load timeline card 0.1.0
 *
 * Battery, car charger, water heater and heat pump on one shared time axis, so you can see when
 * each of them ran. One lane per load, each with its own kW scale. Data is the recorder's
 * statistics (5 minutes for a day, hours for a week), read straight from Home Assistant.
 * The same file is used by the observatory site (public/load-timeline-card.js).
 *
 *   type: custom:load-timeline-card
 *   title: När går elen?        # optional
 *   plain: true                 # no card background (inside a tab-card)
 *   lanes:                      # optional, the defaults below are used otherwise
 *     - id: car
 *       name: Bilen
 *       short: Bil              # column title in the week table, default = name
 *       stat: sensor.x          # W sensor (state_class measurement) or kWh meter (total_increasing)
 *       kind: energy            # power (default) | energy
 *       live: sensor.y          # W sensor for "nu", default = stat
 *       signed: false           # true: positive = charging, negative = discharging
 *       color: "#338ced"
 *       runs: true              # list start and stop times in the fold-out
 *       threshold: 200          # W that counts as running
 */
(() => {
  const VERSION = "0.1.0";
  if (customElements.get("load-timeline-card")) return;

  const LANES = [
    { id: "battery", name: "Batteri", stat: "sensor.growatt_tl_x_xh_tl3_xh_battery_power", signed: true, color: "#00a888", color_out: "#d28e05", soc: "sensor.growatt_tl_x_xh_tl3_xh_battery_state_of_charge", runs: true },
    { id: "car", name: "Bilen", stat: "sensor.goe_404702_eto", kind: "energy", live: "sensor.go_echarger_404702_power_total", color: "#338ced", runs: true },
    { id: "water", name: "Varmvatten", short: "VVB", stat: "sensor.shelly_shem_3_485519d75132_2_current_consumption_total", color: "#e76624", runs: true },
    { id: "heatpump", name: "Luftvärmepump", short: "Värme- pump", stat: "sensor.shellypmminig3_48f6eeb4a5d4_effekt", color: "#9887ef" },
  ];
  const MIN5 = 300000, HOUR = 3600000;
  const REFRESH = 5 * 60000;
  const MAX_KW = 40;            // a bin above this is a meter jump, not a load
  const MERGE_MS = 20 * 60000;  // shorter pauses belong to the same run (the thermostat cycles)
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const nf = (v, d) => v.toLocaleString("sv-SE", { minimumFractionDigits: d, maximumFractionDigits: d });
  const kwTxt = (kw) => `${nf(Math.abs(kw), 2)} kW`;
  const kwhTxt = (k) => `${nf(k, k >= 100 ? 0 : 1)} kWh`;
  const hm = (t) => new Date(t).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
  const dayTxt = (t) => new Date(t).toLocaleDateString("sv-SE", { weekday: "short", day: "numeric", month: "short" });
  const midnight = (t, add = 0) => { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + add); return d.getTime(); };
  const NICE = [0.5, 1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 30, 40];
  const nice = (v) => NICE.find((n) => n >= v * 1.02) || Math.ceil(v);
  const CHEV = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7.41 8.58 12 13.17l4.59-4.59L18 10l-6 6-6-6z"/></svg>';

  const STYLE = `
    :host { display: block; }
    ha-card { display: block; position: relative; padding: 16px 16px 0; overflow: hidden;
      --lt-text: var(--primary-text-color, #e6e6e6); --lt-dim: var(--secondary-text-color, #9aa0a6);
      --lt-line: color-mix(in srgb, var(--lt-text) 13%, transparent);
      --lt-soft: color-mix(in srgb, var(--lt-text) 8%, transparent); color: var(--lt-text); }
    ha-card.plain { background: none; border: 0; box-shadow: none; padding: 4px 4px 0; }
    * { box-sizing: border-box; }
    button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; -webkit-tap-highlight-color: transparent; }
    button:focus-visible { outline: 2px solid var(--lt-text); outline-offset: 1px; }
    .title { font-size: 16px; margin-bottom: 10px; }
    .bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
    .nav { display: flex; align-items: center; gap: 2px; min-width: 0; font-size: 14px; }
    .nav span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .nav button { flex: none; width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; }
    .nav button:hover { background: var(--lt-soft); }
    .nav button:disabled { opacity: .25; cursor: default; background: none; }
    .nav svg { width: 20px; height: 20px; }
    .prev svg { transform: rotate(90deg); } .next svg { transform: rotate(-90deg); }
    .seg { flex: none; display: flex; padding: 2px; border-radius: 999px; background: var(--lt-soft); }
    .seg button { padding: 7px 13px; border-radius: 999px; font-size: 13px; color: var(--lt-dim); }
    .seg button[aria-pressed="true"] { background: var(--lt-line); color: var(--lt-text); }
    .body.old { opacity: .5; transition: opacity .2s; }
    .lane { margin-top: 10px; }
    .lh { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; width: 100%; padding: 0; font-size: 13px; text-align: left; }
    .lh .n { display: flex; align-items: center; gap: 7px; white-space: nowrap; font-size: 14px; }
    .lh .n i, .key i { flex: none; width: 9px; height: 9px; border-radius: 3px; }
    .lh .v { min-width: 0; color: var(--lt-dim); text-align: right; font-variant-numeric: tabular-nums; }
    .lh .v b { font-weight: 500; color: var(--lt-text); }
    .key { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
    .key + .key { margin-left: 10px; }
    svg.plot { display: block; width: 100%; overflow: visible; }
    svg.plot text { font-size: 10px; fill: var(--lt-dim); font-family: inherit; font-variant-numeric: tabular-nums; }
    .gl { stroke: var(--lt-line); stroke-width: 1; shape-rendering: crispEdges; }
    .gl.zero { stroke: color-mix(in srgb, var(--lt-text) 28%, transparent); }
    .gl.day { stroke: color-mix(in srgb, var(--lt-text) 24%, transparent); }
    .gap { fill: color-mix(in srgb, var(--lt-text) 6%, transparent); }
    .plots { touch-action: pan-y; cursor: crosshair; position: relative; }
    .cross { position: absolute; top: 0; bottom: 18px; width: 1px; background: var(--lt-text); opacity: .7; pointer-events: none; display: none; }
    .msg { padding: 28px 0; font-size: 13px; color: var(--lt-dim); text-align: center; }
    .fold { display: flex; align-items: center; justify-content: center; gap: 4px; width: calc(100% + 32px); margin: 10px -16px 0; padding: 8px 16px 9px; border-top: 1px solid var(--lt-line); color: var(--lt-dim); font-size: 13px; }
    ha-card.plain .fold { width: calc(100% + 8px); margin: 10px -4px 0; }
    .fold:hover { color: var(--lt-text); }
    .fold svg { width: 16px; height: 16px; } .fold[aria-expanded="true"] svg { transform: rotate(180deg); }
    .more { margin-top: 14px; font-size: 13px; }
    .runs { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px 24px; }
    .runs h4 { display: flex; align-items: center; gap: 7px; margin: 0 0 5px; font-size: 13px; font-weight: 500; }
    .runs h4 i { width: 9px; height: 9px; border-radius: 3px; }
    .r { display: flex; justify-content: space-between; gap: 10px; padding: 3px 0; font-variant-numeric: tabular-nums; }
    .r span:last-child, .none { color: var(--lt-dim); }
    .scroll { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
    th, td { padding: 5px 0 5px 8px; text-align: right; white-space: nowrap; font-weight: 400; }
    th { font-size: 11px; color: var(--lt-dim); vertical-align: bottom; } th:first-child, td:first-child { text-align: left; padding-left: 0; }
    td { border-top: 1px solid var(--lt-line); } tr.sum td { font-weight: 500; }
    .note { margin-top: 10px; font-size: 11px; line-height: 1.4; color: var(--lt-dim); }
  `;

  class LoadTimelineCard extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._mode = "day"; this._off = 0; this._open = false; this._cache = new Map(); this._w = 0; this._seq = 0;
      this.shadowRoot.addEventListener("click", (e) => this._click(e));
      this._ro = new ResizeObserver((en) => {
        const w = Math.round(en[0].contentRect.width);
        if (w && w !== this._w) { this._w = w; this._draw(); }
      });
    }
    static getStubConfig() { return {}; }
    setConfig(config) {
      this._config = config || {};
      this._lanes = (this._config.lanes && this._config.lanes.length ? this._config.lanes : LANES)
        .map((l) => ({ threshold: 200, ...(LANES.find((d) => d.id === l.id) || {}), ...l }));
      if (this._lanes.some((l) => !l.stat)) throw new Error("Varje rad i lanes behöver stat");
      this._cache.clear();
      this._shell();
      this._load();
    }
    set hass(h) { this._hass = h; this._load(); this._live(); }
    getCardSize() { return 8; }
    getGridOptions() { return { columns: 12, min_columns: 6 }; }
    connectedCallback() {
      this._timer = setInterval(() => this._load(), 60000);
      if (this._root) this._ro.observe(this._root.querySelector(".body"));
      this._load();
    }
    disconnectedCallback() { clearInterval(this._timer); this._ro.disconnect(); }

    // ------------------------------------------------------------ time window

    _window() {
      const now = Date.now();
      if (this._mode === "week") {
        const start = midnight(now, -6 - 7 * this._off), end = this._off ? midnight(start, 7) : now;
        return { start, end, right: midnight(start, 7), step: HOUR, label: this._off ? `${dayTxt(start)} – ${dayTxt(end - 1)}` : "Senaste 7 dygnen" };
      }
      if (!this._off) {
        const end = Math.floor(now / MIN5) * MIN5;
        return { start: end - 24 * HOUR, end, right: end, step: MIN5, label: "Senaste 24 tim" };
      }
      const start = midnight(now, -this._off), end = midnight(start, 1);
      return { start, end, right: end, step: MIN5, label: `${this._off === 1 ? "Igår, " : ""}${dayTxt(start)}` };
    }
    get _key() { return `${this._mode}${this._off}`; }

    // ------------------------------------------------------------ data

    async _load() {
      if (!this._hass || !this._lanes || !this.isConnected || document.hidden) return;
      const key = this._key, hit = this._cache.get(key), age = hit ? Date.now() - hit.at : Infinity;
      if (age < (this._off ? 6 * HOUR : REFRESH) || this._busy === key) return;
      if (this._failed && this._failed.key === key && Date.now() - this._failed.at < 60000) return;
      this._busy = key;
      const seq = ++this._seq, W = this._window();
      if (!hit) this._draw();
      try {
        const data = await this._fetch(W);
        this._failed = null;
        if (this._cache.size > 30) this._cache.clear();
        this._cache.set(key, data);
      } catch (e) {
        this._failed = { key, at: Date.now(), text: e?.message || e?.code || String(e) };
      }
      if (seq === this._seq) this._busy = null;
      if (key === this._key) this._draw();
    }

    _stats(ids, start, end, period) {
      return this._hass.callWS({
        type: "recorder/statistics_during_period", start_time: new Date(start).toISOString(), end_time: new Date(end).toISOString(),
        statistic_ids: ids, period, types: ["mean", "change"], units: { energy: "kWh", power: "W" },
      });
    }

    async _fetch(W) {
      const ids = this._lanes.map((l) => l.stat);
      let fine = {}, hourly = {};
      if (W.step === MIN5) {
        fine = await this._stats(ids, W.start, W.end, "5minute");
        // Five-minute statistics are purged after some days; older days only exist per hour.
        if (ids.some((id) => !(fine[id] || []).length)) hourly = await this._stats(ids, W.start, W.end, "hour");
      } else {
        // Charging and discharging within the same hour cancel out in an hourly mean, so the
        // battery is always summed from the five-minute values when they exist.
        const signed = this._lanes.filter((l) => l.signed).map((l) => l.stat);
        const tail = Math.max(W.start, W.end - 2 * HOUR);
        const [h, s, t] = await Promise.all([
          this._stats(ids, W.start, W.end, "hour"),
          signed.length ? this._stats(signed, W.start, W.end, "5minute") : {},
          this._off ? {} : this._stats(ids, tail, W.end, "5minute"),
        ]);
        hourly = h;
        fine = { ...t, ...s };
      }
      const n = Math.round((W.right - W.start) / W.step);
      const lanes = this._lanes.map((l) => {
        const add = (rows, period) => {
          const p = new Float64Array(n), q = new Float64Array(n), ms = new Float64Array(n), stepMs = period === "hour" ? HOUR : MIN5;
          for (const r of rows || []) {
            const t = +new Date(r.start);
            const v = l.kind === "energy" ? r.change : r.mean;
            if (v === null || v === undefined || !Number.isFinite(+v)) continue;
            let kw = l.kind === "energy" ? Math.max(0, +v) / (stepMs / HOUR) : +v / 1000;
            if (Math.abs(kw) > MAX_KW) continue;
            if (!l.signed) kw = Math.max(0, kw);
            for (let u = Math.max(t, W.start); u < Math.min(t + stepMs, W.right); u += Math.min(stepMs, W.step)) {
              const i = Math.floor((u - W.start) / W.step), d = Math.min(stepMs, W.step);
              if (i < 0 || i >= n) continue;
              ms[i] += d;
              if (kw >= 0) p[i] += kw * d / HOUR; else q[i] -= kw * d / HOUR;
            }
          }
          return { p, q, ms };
        };
        const a = add(fine[l.stat], "5minute"), b = add(hourly[l.stat], "hour");
        // Per bin: keep the source that covers most of it.
        const up = new Array(n).fill(null), down = new Array(n).fill(null);
        for (let i = 0; i < n; i++) {
          const src = a.ms[i] >= b.ms[i] ? a : b;
          if (!src.ms[i]) continue;
          up[i] = src.p[i]; down[i] = src.q[i];        // kWh in the bin
        }
        const sum = (x) => x.reduce((s, v) => s + (v || 0), 0);
        const coarse = W.step === MIN5 && !(fine[l.stat] || []).length && (hourly[l.stat] || []).length > 0;
        return { l, up, down, coarse, sumUp: sum(up), sumDown: sum(down), has: up.some((v) => v !== null) };
      });
      return { at: Date.now(), W, n, lanes };
    }

    _runs(lane, series) {
      const { W, n } = this._data, out = [];
      const lim = lane.l.threshold / 1000 * (W.step / HOUR);
      let cur = null;
      for (let i = 0; i < n; i++) {
        const v = series[i];
        if (v === null || v < lim) continue;
        const t = W.start + i * W.step;
        if (cur && t - cur.end <= MERGE_MS) { cur.end = t + W.step; cur.kwh += v; }
        else { cur = { start: t, end: t + W.step, kwh: v }; out.push(cur); }
      }
      return out.filter((r) => r.kwh >= 0.05);
    }

    // ------------------------------------------------------------ render

    _shell() {
      const c = this._config;
      this.shadowRoot.innerHTML = `<style>${STYLE}</style><ha-card class="${c.plain ? "plain" : ""}">
        ${c.title ? `<div class="title">${esc(c.title)}</div>` : ""}
        <div class="bar"><div class="nav"><button class="prev" data-a="prev" aria-label="Bakåt">${CHEV}</button><span class="lab" aria-live="polite"></span><button class="next" data-a="next" aria-label="Framåt">${CHEV}</button></div>
        <div class="seg"><button data-a="day">Dygn</button><button data-a="week">Vecka</button></div></div>
        <div class="body"></div><div class="more" hidden></div>
        <button class="fold" data-a="fold"><span></span>${CHEV}</button></ha-card>`;
      this._root = this.shadowRoot.querySelector("ha-card");
      this._w = 0;
      this._ro.disconnect();
      if (this.isConnected) this._ro.observe(this._root.querySelector(".body"));
      this._draw();
    }

    _draw() {
      if (!this._root) return;
      const $ = (q) => this._root.querySelector(q);
      const hit = this._cache.get(this._key), D = hit || this._data;
      $(".lab").textContent = this._window().label;
      $(".next").disabled = !this._off;
      this._root.querySelectorAll(".seg button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.a === this._mode)));
      $(".fold").setAttribute("aria-expanded", String(this._open));
      $(".fold span").textContent = this._open ? "Dölj tider" : "Visa tider";
      const failed = this._failed && this._failed.key === this._key ? this._failed.text : null;
      const body = $(".body"), more = $(".more");
      body.classList.toggle("old", !hit && !!D && !failed);
      if (failed && !hit) { this._data = null; body.innerHTML = `<div class="msg">Kunde inte läsa historiken: ${esc(failed)}</div>`; more.hidden = true; return; }
      if (!D) { body.innerHTML = '<div class="msg">Hämtar historik…</div>'; more.hidden = true; return; }
      this._data = D;
      const w = this._w || body.clientWidth;
      if (!w) return;
      const L = 28, PW = w - L - 2;
      this._geo = { L, PW };
      const x = (t) => L + ((t - D.W.start) / (D.W.right - D.W.start)) * PW;
      const ticks = this._ticks(D.W, w);
      body.innerHTML = `<div class="plots">${D.lanes.map((ln, i) => this._lane(ln, i, x, ticks, w)).join("")}
        <svg class="plot" height="18" viewBox="0 0 ${w} 18" aria-hidden="true">${ticks.filter((k) => k.text).map((k) => `<text x="${x(k.at).toFixed(1)}" y="13" text-anchor="middle">${esc(k.text)}</text>`).join("")}</svg><div class="cross"></div></div>`;
      const plots = $(".plots");
      const move = (e) => this._hover(e.clientX - plots.getBoundingClientRect().left);
      plots.addEventListener("pointerdown", (e) => { e.stopPropagation(); move(e); });
      plots.addEventListener("pointermove", move);
      plots.addEventListener("pointerleave", () => this._hover(null));
      // A sideways drag reads the chart; it must not switch tab in a surrounding tab-card.
      for (const ev of ["touchstart", "touchmove", "touchend"]) plots.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
      more.hidden = !this._open;
      if (this._open) more.innerHTML = this._more();
      this._head(null);
    }

    _ticks(W, w) {
      const out = [];
      if (W.step === HOUR) {
        for (let d = 0; d < 7; d++) {
          const a = midnight(W.start, d);
          out.push({ line: a, day: true, at: a + 12 * HOUR, text: new Date(a).toLocaleDateString("sv-SE", w < 420 ? { weekday: "short" } : { weekday: "short", day: "numeric" }) });
        }
        return out;
      }
      const every = w < 520 ? 4 : 2;
      for (let t = midnight(W.start); t <= W.right; t += HOUR) {
        const h = new Date(t).getHours();
        if (t < W.start || h % every) continue;
        const edge = t - W.start < 0.3 * HOUR || W.right - t < 0.3 * HOUR;
        out.push({ line: t, day: h === 0, at: t, text: edge ? "" : String(h).padStart(2, "0") });
      }
      return out;
    }

    _lane(ln, i, x, ticks, w) {
      const { L } = this._geo, { W, n } = this._data, l = ln.l, toKw = HOUR / W.step;
      const top = 8, peak = (s) => Math.max(0, ...s.map((v) => (v || 0) * toKw));
      const hi = nice(Math.max(peak(ln.up), 0.3)), lo = l.signed ? nice(Math.max(peak(ln.down), 0.3)) : 0;
      const H = l.signed ? 92 : 58, k = H / (hi + lo), y = (kw) => top + (hi - kw) * k, y0 = y(0);
      const area = (s, sign) => {
        let d = "", open = false;
        for (let j = 0; j <= n; j++) {
          const v = j < n ? s[j] : null, px = x(W.start + j * W.step).toFixed(1);
          if (v === null || v <= 0) { if (open) { d += `V${y0.toFixed(1)}Z`; open = false; } continue; }
          const py = y(sign * v * toKw).toFixed(1);
          d += open ? `V${py}` : `M${px} ${y0.toFixed(1)}V${py}`;
          open = true;
          d += `H${x(W.start + (j + 1) * W.step).toFixed(1)}`;
        }
        return d;
      };
      let gaps = "";
      const last = Math.min(n, Math.floor((W.end - W.start) / W.step));
      for (let j = 0, a = -1; j <= last; j++) {
        const miss = j < last && ln.up[j] === null;
        if (miss && a < 0) a = j;
        if (!miss && a >= 0) {
          // The newest bins are always a few minutes late; that is not missing data.
          if ((j - a) * W.step >= 30 * 60000) gaps += `<rect class="gap" x="${x(W.start + a * W.step).toFixed(1)}" y="${top}" width="${(x(W.start + j * W.step) - x(W.start + a * W.step)).toFixed(1)}" height="${H}"><title>Data saknas</title></rect>`;
          a = -1;
        }
      }
      const lab = (kw, neg) => `<text x="${L - 5}" y="${(y(neg ? -kw : kw) + 3.5).toFixed(1)}" text-anchor="end">${kw.toLocaleString("sv-SE")}</text>`;
      const hl = (kw, c = "") => `<line class="gl ${c}" x1="${L}" x2="${w - 2}" y1="${y(kw).toFixed(1)}" y2="${y(kw).toFixed(1)}"/>`;
      const zeroLab = !l.signed || (y0 - top > 12 && top + H - y0 > 12) ? lab(0) : "";
      return `<div class="lane"><button class="lh" data-a="info" data-id="${esc(l.live || l.stat)}"><span class="n">${l.signed ? "" : `<i style="background:${esc(l.color)}"></i>`}${esc(l.name)}</span><span class="v" data-lane="${i}"></span></button>
        <svg class="plot" height="${top + H + 6}" viewBox="0 0 ${w} ${top + H + 6}" role="img" aria-label="${esc(`${l.name}, kilowatt över tid`)}">
        ${gaps}${ticks.map((t) => `<line class="gl ${t.day ? "day" : ""}" x1="${x(t.line).toFixed(1)}" x2="${x(t.line).toFixed(1)}" y1="${top}" y2="${top + H}"/>`).join("")}
        ${hl(hi)}${lo ? hl(-lo) : ""}
        <path d="${area(ln.up, 1)}" fill="${esc(l.color)}"/>${l.signed ? `<path d="${area(ln.down, -1)}" fill="${esc(l.color_out || l.color)}"/>` : ""}
        ${hl(0, "zero")}${lab(hi)}${lo ? lab(lo, true) : ""}${zeroLab}</svg></div>`;
    }

    _live() { if (this._hi === null || this._hi === undefined) this._head(null); }

    // Header texts: totals and the value right now, or the value under the crosshair.
    _head(i) {
      const D = this._data;
      if (!D || !this._root) return;
      const num = (id) => { const v = parseFloat(this._hass?.states?.[id]?.state); return Number.isFinite(v) ? v : null; };
      const sw = (c, t) => `<span class="key"><i style="background:${esc(c)}"></i>${t}</span>`;
      this._root.querySelectorAll("[data-lane]").forEach((el) => {
        const ln = D.lanes[+el.dataset.lane], l = ln.l, toKw = HOUR / D.W.step;
        let html;
        if (i !== null) {
          const a = ln.up[i], b = ln.down[i];
          if (a === null) html = "ingen data";
          else if (l.signed) {
            const u = a * toKw, d = b * toKw, parts = [];
            if (u >= 0.02) parts.push(sw(l.color, `laddar <b>${kwTxt(u)}</b>`));
            if (d >= 0.02) parts.push(sw(l.color_out, `ger <b>${kwTxt(d)}</b>`));
            html = parts.join("") || "vilar";
          } else html = `<b>${kwTxt(a * toKw)}</b>`;
        } else if (!ln.has) html = "ingen data";
        else {
          const now = !this._off ? num(l.live || l.stat) : null, soc = !this._off && l.soc ? num(l.soc) : null;
          const total = l.signed ? sw(l.color, `laddat <b>${kwhTxt(ln.sumUp)}</b>`) + sw(l.color_out, `gett <b>${kwhTxt(ln.sumDown)}</b>`) : `<b>${kwhTxt(ln.sumUp)}</b>`;
          html = total + (soc !== null ? ` · ${Math.round(soc)} %` : now !== null && !l.signed ? (now < 5 ? " · av nu" : ` · nu ${kwTxt(now / 1000)}`) : "");
        }
        if (el._h !== html) { el._h = html; el.innerHTML = html; }
      });
    }

    _hover(px) {
      const D = this._data;
      if (!D || !this._geo) return;
      const { L, PW } = this._geo, cross = this._root.querySelector(".cross");
      let i = px === null ? null : Math.floor(((px - L) / PW) * D.n);
      const last = Math.floor((D.W.end - 1 - D.W.start) / D.W.step);
      if (i !== null && (i < 0 || i >= D.n || i > last)) i = null;
      if (i === this._hi) return;
      this._hi = i;
      if (cross) { cross.style.display = i === null ? "none" : "block"; if (i !== null) cross.style.left = `${L + ((i + 0.5) / D.n) * PW}px`; }
      const t = D.W.start + (i || 0) * D.W.step;
      this._root.querySelector(".lab").textContent = i === null ? this._window().label
        : D.W.step === HOUR ? `${dayTxt(t)} ${hm(t)}–${hm(t + HOUR)}` : `${this._off ? "" : midnight(t) === midnight(Date.now()) ? "Idag " : "Igår "}${hm(t)}`;
      this._head(i);
    }

    // Fold-out: start and stop times for a day, kWh per day for a week.
    _more() {
      const D = this._data, W = D.W;
      const cols = D.lanes.flatMap((ln) => ln.l.signed
        ? [{ ln, s: ln.up, c: ln.l.color, t: `${ln.l.name} laddat`, sum: ln.sumUp }, { ln, s: ln.down, c: ln.l.color_out, t: `${ln.l.name} gett`, sum: ln.sumDown }]
        : [{ ln, s: ln.up, c: ln.l.color, t: ln.l.name, short: ln.l.short, sum: ln.sumUp }]);
      const note = `<div class="note">${W.step === HOUR ? "Staplarna är timmedel." : D.lanes.some((l) => l.coarse) ? "Äldre dygn finns bara timvis för en del av raderna." : "Femminutersvärden. Pauser under 20 minuter räknas till samma pass."} Varje rad har sin egen kW-skala. Hämtad ${hm(D.at)}.</div>`;
      if (W.step === HOUR) {
        const v = (k) => (k < 0.05 ? "–" : nf(k, 1));
        const rows = [6, 5, 4, 3, 2, 1, 0].map((d) => {
          const a = midnight(W.start, d), b = midnight(W.start, d + 1);
          if (a >= W.end) return "";
          return `<tr><td>${esc(dayTxt(a))}</td>${cols.map((c) => {
            const part = c.s.slice(Math.round((a - W.start) / W.step), Math.round((b - W.start) / W.step));
            return `<td>${part.every((x) => x === null) ? "?" : v(part.reduce((s, x) => s + (x || 0), 0))}</td>`;
          }).join("")}</tr>`;
        }).join("");
        return `<div class="scroll"><table><tr><th>kWh</th>${cols.map((c) => `<th>${esc(c.short || c.t).replace(" ", "<br>")}</th>`).join("")}</tr>${rows}<tr class="sum"><td>Summa</td>${cols.map((c) => `<td>${v(c.sum)}</td>`).join("")}</tr></table></div>${note}`;
      }
      const blocks = cols.map((c) => {
        let inner;
        if (!c.ln.has) inner = '<div class="none">Ingen data</div>';
        else if (c.ln.l.runs) {
          const runs = this._runs(c.ln, c.s).reverse();
          inner = runs.map((r) => `<div class="r"><span>${hm(r.start)}–${hm(r.end)}</span><span>${kwhTxt(r.kwh)}</span></div>`).join("") || '<div class="none">Inte igång</div>';
        } else {
          const kw = c.s.filter((x) => x !== null).map((x) => x * HOUR / W.step), top = Math.max(...kw);
          inner = `<div class="r"><span>Totalt</span><span>${kwhTxt(c.sum)}</span></div><div class="r"><span>Snitt</span><span>${kwTxt(kw.reduce((a, b) => a + b, 0) / kw.length)}</span></div><div class="r"><span>Högst, ${hm(W.start + c.s.findIndex((x) => x !== null && x * HOUR / W.step === top) * W.step)}</span><span>${kwTxt(top)}</span></div>`;
        }
        return `<div><h4><i style="background:${esc(c.c)}"></i>${esc(c.t)}</h4>${inner}</div>`;
      }).join("");
      return `<div class="runs">${blocks}</div>${note}`;
    }

    _click(e) {
      const b = e.target.closest?.("[data-a]");
      if (!b) return;
      const a = b.dataset.a;
      if (a === "info") return void this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId: b.dataset.id }, bubbles: true, composed: true }));
      if (a === "fold") this._open = !this._open;
      if (a === "prev") this._off += 1;
      if (a === "next") this._off = Math.max(0, this._off - 1);
      if ((a === "day" || a === "week") && a !== this._mode) { this._mode = a; this._off = 0; }
      this._hi = null;
      this._draw();
      this._load();
    }
  }
  customElements.define("load-timeline-card", LoadTimelineCard);
  window.customCards = window.customCards || [];
  window.customCards.push({ type: "load-timeline-card", name: "Load timeline", description: "Batteri, bil, varmvatten och värmepump på samma tidslinje" });
  console.info("load-timeline-card", VERSION);
})();
