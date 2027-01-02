// Observatory-sajt: liten server utan beroenden (Node 22+).
// Håller HA-token på serversidan, prenumererar på HA:s WebSocket-API och
// skickar bara de entiteter som står i config.json vidare till webbläsaren.
import http from 'node:http';
import { readFile, writeFile, rename, mkdir, readdir, unlink } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual, createHash } from 'node:crypto';
import { Readable } from 'node:stream';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(ROOT, 'public');
const CONFIG = JSON.parse(readFileSync(process.env.CONFIG_FILE || join(ROOT, 'config.json'), 'utf8'));

const HA_URL = (process.env.HA_URL || '').replace(/\/+$/, '');
const HA_TOKEN = process.env.HA_TOKEN || '';
const PORT = Number(process.env.PORT || 8780);
const BIND = process.env.BIND || '0.0.0.0';
const BASIC_AUTH = process.env.BASIC_AUTH || ''; // "användare:lösenord", valfritt
const STATS_TTL = 5 * 60 * 1000;

if (!HA_URL || !HA_TOKEN) {
  console.error('Sätt HA_URL och HA_TOKEN (se .env.example).');
  process.exit(1);
}

// Allowlist: alla entitets-id i card-konfigurationen.
const ID_RE = /^[a-z_]+\.[a-z0-9_]+$/;
// Alla strängvärden (även i nästlade objekt) som ser ut som entitets-id i card, house och water.
const collectIds = (o, out = []) => { for (const v of Object.values(o || {})) { if (typeof v === 'string') { if (ID_RE.test(v)) out.push(v); } else if (v && typeof v === 'object') collectIds(v, out); } return out; };
const ALLOWED = new Set([...collectIds(CONFIG.card), ...collectIds(CONFIG.house), ...collectIds(CONFIG.water), ...collectIds(CONFIG.heatpump), ...collectIds(CONFIG.solar), ...collectIds(CONFIG.ftx), ...collectIds(CONFIG.charger), ...collectIds(CONFIG.battery), ...collectIds(CONFIG.timeline), ...collectIds(CONFIG.car), ...collectIds(CONFIG.temps), ...collectIds(CONFIG.spa), ...collectIds(CONFIG.radiators), ...(((CONFIG.calendar || {}).sports || {}).sensors || []).map(x => x.entity).filter(id => ID_RE.test(id || ''))]);
const DATA_DIR = process.env.DATA_DIR || join(ROOT, 'data');
const LAYOUT_FILE = join(DATA_DIR, 'layout.json');
const THEME_DIR = join(DATA_DIR, 'themes'), THEME_DEFAULT = join(DATA_DIR, 'theme-default.json');
const STATS_IDS = new Set([CONFIG.card.solar, CONFIG.card.load, CONFIG.card.grid].filter(Boolean));
const ATTR_ALLOW = CONFIG.attributes || {};
const BASE_ATTRS = ['unit_of_measurement', 'friendly_name', 'device_class'];

const states = new Map();
let connected = false;
const clients = new Set();

// Personernas bildsökväg stannar på servern (skickas inte till webbläsaren), se personImage
const PEOPLE = new Set(((CONFIG.house && CONFIG.house.people) || []).map(p => p.entity));
const PICS = new Map();
// Matcher från Team Tracker (Patrik 2026-11-20): hela tillståndet sparas här, bara det som behövs blir kalenderhändelser
const SPORT_CFG = (CONFIG.calendar || {}).sports || null;
const SPORT_IDS = new Set(((SPORT_CFG && SPORT_CFG.sensors) || []).map(x => x.entity));
const SPORT = new Map();
const MEDIA_PIC_IDS = new Set((((CONFIG.house || {}).media || {}).players || []).map(p => p.entity));
function keepPic(s) {
  if (!s) return;
  if (PEOPLE.has(s.entity_id)) PICS.set(s.entity_id, s.attributes && s.attributes.entity_picture);
  if (SPORT_IDS.has(s.entity_id)) SPORT.set(s.entity_id, s);
  if (MEDIA_PIC_IDS.has(s.entity_id)) PICS.set(s.entity_id, s.attributes && (s.attributes.entity_picture_local || s.attributes.entity_picture));
}
function slim(s) {
  if (!s) return null;
  const keep = [...BASE_ATTRS, ...(ATTR_ALLOW[s.entity_id] || [])];
  const attributes = {};
  if (keep.includes('*')) Object.assign(attributes, s.attributes || {});
  else for (const k of keep) if (s.attributes && k in s.attributes) attributes[k] = s.attributes[k];
  return { entity_id: s.entity_id, state: s.state, attributes, last_updated: s.last_updated, last_changed: s.last_changed };
}

function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    // En ström som inte tar emot (stängd flik bakom en proxy som inte släppt anslutningen) stängs
    // i stället för att buffra upp allt mer för varje sidbyte (0.49.1)
    if (res.destroyed || res.writableLength > 512 * 1024) { dropClient(res); continue; }
    res.write(msg);
  }
}
function dropClient(res) { clients.delete(res); try { res.destroy(); } catch {} }

// ---------- Home Assistant WebSocket ----------
let ws = null, nextId = 1, retry = 1000;
const pending = new Map();

const haSlow = []; // de senaste långsamma HA-frågorna (typ och tid), för /api/diag
function haCall(msg, timeout = 15000) {
  const t0 = Date.now();
  return haCall0(msg, timeout).finally(() => { const ms = Date.now() - t0; if (ms > 1500) { haSlow.push({ type: msg.type, ms, at: new Date().toISOString() }); if (haSlow.length > 30) haSlow.shift(); } });
}
function haCall0(msg, timeout) {
  return new Promise((resolve, reject) => {
    if (!ws || !connected) return reject(new Error('Inte ansluten till Home Assistant'));
    const id = nextId++;
    const t = setTimeout(() => { pending.delete(id); reject(new Error('Timeout mot Home Assistant')); }, timeout);
    pending.set(id, { resolve: r => { clearTimeout(t); resolve(r); }, reject: e => { clearTimeout(t); reject(e); } });
    ws.send(JSON.stringify({ id, ...msg }));
  });
}

function connect() {
  const url = HA_URL.replace(/^http/, 'ws') + '/api/websocket';
  ws = new WebSocket(url);
  ws.addEventListener('message', async ev => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: HA_TOKEN }));
    else if (m.type === 'auth_invalid') { console.error('HA nekade token:', m.message); ws.close(); }
    else if (m.type === 'auth_ok') {
      connected = true; retry = 1000;
      console.log(`Ansluten till Home Assistant ${m.ha_version || ''}`);
      try {
        const all = await haCall({ type: 'get_states' });
        for (const s of all) if (ALLOWED.has(s.entity_id)) { states.set(s.entity_id, slim(s)); keepPic(s); }
        await haCall({ type: 'subscribe_events', event_type: 'state_changed' });
        broadcast('snapshot', snapshot());
      } catch (e) { console.error('Startfel:', e.message); }
    } else if (m.type === 'result') {
      const p = pending.get(m.id); if (!p) return; pending.delete(m.id);
      m.success ? p.resolve(m.result) : p.reject(new Error(m.error && m.error.message || 'HA-fel'));
    } else if (m.type === 'event' && m.event && m.event.event_type === 'state_changed') {
      const d = m.event.data;
      if (!ALLOWED.has(d.entity_id)) return;
      const s = slim(d.new_state); keepPic(d.new_state);
      if (s) states.set(d.entity_id, s); else states.delete(d.entity_id);
      broadcast('state', s || { entity_id: d.entity_id, state: 'unavailable', attributes: {} });
    }
  });
  const sock = ws;
  let done = false;
  const lost = () => {
    if (done) return; done = true;
    const was = connected; connected = false;
    for (const p of pending.values()) p.reject(new Error('Anslutningen bröts'));
    pending.clear();
    if (was) { console.warn('Tappade HA, försöker igen …'); broadcast('snapshot', snapshot()); }
    try { sock.close(); } catch {}
    setTimeout(connect, retry); retry = Math.min(retry * 2, 60000);
  };
  ws.addEventListener('close', lost);
  ws.addEventListener('error', e => { console.warn('WebSocket-fel:', e.message || e.type); lost(); });
}

function snapshot() {
  return { connected, states: Object.fromEntries(states) };
}

// ---------- Statistik (cachad) ----------
const statsCache = new Map();
async function stats(hours) {
  const h = Math.max(1, Math.min(168, Math.round(hours) || 24));
  const hit = statsCache.get(h);
  if (hit && Date.now() - hit.at < STATS_TTL) return hit.data;
  const start = new Date(Date.now() - h * 3600 * 1000); start.setMinutes(0, 0, 0);
  const data = await haCall({
    type: 'recorder/statistics_during_period', start_time: start.toISOString(),
    statistic_ids: [...STATS_IDS], period: 'hour', types: ['mean'],
  });
  statsCache.set(h, { at: Date.now(), data });
  return data;
}

// ---------- Historik för en entitet (detaljpanelen) ----------
const histCache = new Map();
const HIST_ATTRS = Object.assign({}, ...[CONFIG.spa, CONFIG.radiators].filter(Boolean).map(x => x.history_attrs || {}));
// Samma fråga som redan är på väg till HA delas (snabba sidbyten ska inte köa upp frågor i HA)
const inflight = new Map();
function shared(key, fn) {
  let p = inflight.get(key);
  if (!p) { p = fn().finally(() => inflight.delete(key)); inflight.set(key, p); }
  return p;
}
function history(id, hours, attr) { return shared('h|' + id + '|' + hours + '|' + (attr || ''), () => history0(id, hours, attr)); }
async function history0(id, hours, attr) {
  if (!ALLOWED.has(id)) throw Object.assign(new Error('Entiteten är inte tillåten'), { code: 403 });
  if (attr) return attrHistory(id, hours, attr);
  const h = Math.max(1, Math.min(168, Math.round(hours) || 24));
  const key = id + '|' + h;
  const hit = histCache.get(key);
  if (hit && Date.now() - hit.at < 60 * 1000) return hit.data;
  const start = new Date(Date.now() - h * 3600 * 1000).toISOString();
  let points = [];
  try {
    const st = await haCall({ type: 'recorder/statistics_during_period', start_time: start,
      statistic_ids: [id], period: h > 48 ? 'hour' : '5minute', types: ['mean'] });
    points = (st[id] || []).filter(r => r.mean != null).map(r => [r.start, r.mean]);
  } catch {}
  if (!points.length) {
    const hs = await haCall({ type: 'history/history_during_period', start_time: start, entity_ids: [id],
      minimal_response: true, no_attributes: true, significant_changes_only: false });
    const rows = hs[id] || [];
    let lastT = 0;
    for (const r of rows) {
      const v = parseFloat(r.s); const t = (r.lu || r.lc || 0) * 1000;
      if (!Number.isFinite(v)) continue;
      if (rows.length > 600 && t - lastT < 120000) continue; // gles ut täta sensorer
      points.push([t, v]); lastT = t;
    }
  }
  const data = { entity_id: id, hours: h, points };
  histCache.set(key, { at: Date.now(), data });
  return data;
}

// Historik för ett attribut (t.ex. termostatens vattentemperatur); bara attribut som står i config history_attrs
async function attrHistory(id, hours, attr) {
  if (!(HIST_ATTRS[id] || []).includes(attr)) throw Object.assign(new Error('Attributet är inte tillåtet'), { code: 403 });
  const h = Math.max(1, Math.min(168, Math.round(hours) || 24));
  const key = id + '|' + attr + '|' + h, hit = histCache.get(key);
  if (hit && Date.now() - hit.at < 60 * 1000) return hit.data;
  const start = new Date(Date.now() - h * 3600 * 1000).toISOString();
  const hs = await haCall({ type: 'history/history_during_period', start_time: start, entity_ids: [id],
    minimal_response: false, no_attributes: false, significant_changes_only: false });
  const points = []; let last = null;
  for (const r of hs[id] || []) {
    const a = r.a || {}; const v = parseFloat(a[attr]); const t = (r.lu || r.lc || 0) * 1000;
    if (!Number.isFinite(v) || !t) continue;
    if (v === last && points.length && t - points[points.length - 1][0] < 1800e3) continue;
    points.push([t, v]); last = v;
  }
  const heat = (hs[id] || []).map(r => [(r.lu || r.lc || 0) * 1000, (r.a || {}).hvac_action === 'heating' ? 1 : 0]);
  const data = { entity_id: id, attr, hours: h, points, heating: heat };
  histCache.set(key, { at: Date.now(), data });
  return data;
}

// ---------- Tidslinjen (batteri, bil, varmvatten, värmepump på samma tidsaxel) ----------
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

// ---------- Dygnsvis förändring (staplar per dag) ----------
const dailyCache = new Map();
function daily(id, days, stat = 'change') { return shared('d|' + id + '|' + days + '|' + stat, () => daily0(id, days, stat)); }
async function daily0(id, days, stat = 'change') {
  if (!['change', 'mean', 'max'].includes(stat)) stat = 'change';
  if (!ALLOWED.has(id)) throw Object.assign(new Error('Entiteten är inte tillåten'), { code: 403 });
  const n = Math.max(1, Math.min(60, Math.round(days) || 14));
  const key = id + '|' + n + '|' + stat, hit = dailyCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
  const start = new Date(localStart('day').t - (n - 1) * 86400000).toISOString();
  const st = await haCall({ type: 'recorder/statistics_during_period', start_time: start, statistic_ids: [id], period: 'day', types: [stat] });
  const data = { entity_id: id, days: n, stat, points: (st[id] || []).filter(r => r[stat] != null).map(r => [r.start, r[stat]]) };
  dailyCache.set(key, { at: Date.now(), data });
  return data;
}

// Månadsvis förändring (för års- och månadsjämförelser), n månader bakåt inklusive innevarande
async function monthly(id, months, stat = 'change') {
  if (!['change', 'mean'].includes(stat)) stat = 'change';
  if (!ALLOWED.has(id)) throw Object.assign(new Error('Entiteten är inte tillåten'), { code: 403 });
  const n = Math.max(1, Math.min(48, Math.round(months) || 24));
  const key = 'm|' + id + '|' + n + '|' + stat, hit = dailyCache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.data;
  const d = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit' }).format(Date.now()).split('-').map(Number);
  const guess = Date.UTC(d[0], d[1] - 1 - (n - 1), 1);
  const start = new Date(guess - tzOffset(guess)).toISOString();
  const st = await haCall({ type: 'recorder/statistics_during_period', start_time: start, statistic_ids: [id], period: 'month', types: [stat] });
  const data = { entity_id: id, months: n, stat, points: (st[id] || []).filter(r => r[stat] != null).map(r => [r.start, r[stat]]) };
  dailyCache.set(key, { at: Date.now(), data });
  return data;
}

// ---------- Årets laddning (hemma från elnätet, hemma på solel, borta) ----------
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
    const id = EVY_CFG.entities.charger;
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

// ---------- Kalender (kioskens kolumn) ----------
// Bara kalendrar som står i config.calendar läses. Händelserna hämtas via HA:s REST-API och sparas 5 min.
const CAL = CONFIG.calendar || {};
const CAL_IDS = new Set([...(CAL.calendars || []).map(c => c.entity), CAL.namedays].filter(id => id && ID_RE.test(id)));
let calCache = null;
async function calEvents(id, start, end) {
  const r = await fetch(`${HA_URL}/api/calendars/${encodeURIComponent(id)}?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`,
    { headers: { Authorization: `Bearer ${HA_TOKEN}` }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`Kalendern ${id} svarade ${r.status}`);
  return (await r.json()).map(e => {
    const s = e.start || {}, en = e.end || {};
    // Bara rubrik, tid och plats skickas vidare; beskrivningar stannar i HA
    return { cal: id, title: String(e.summary || '').slice(0, 200), all_day: !!s.date, start: s.dateTime || s.date, end: en.dateTime || en.date,
      location: e.location ? String(e.location).split(',')[0].slice(0, 80) : null };
  });
}
// Väderprognos per timme och dag till väderpanelen (samma väderentitet som kalendern), sparas 10 min
let wxCache = null;
async function weatherForecast() {
  if (wxCache && Date.now() - wxCache.at < 10 * 60 * 1000) return wxCache.data;
  const id = CAL.weather; if (!id || !ID_RE.test(id)) throw Object.assign(new Error('Ingen väderentitet i config'), { code: 404 });
  const get = async type => { const r = await haCall({ type: 'call_service', domain: 'weather', service: 'get_forecasts', service_data: { type }, target: { entity_id: id }, return_response: true });
    return ((((r || {}).response || {})[id] || {}).forecast || []); };
  const map = f => ({ t: f.datetime, cond: f.condition, temp: f.temperature, lo: f.templow, rain: f.precipitation, prob: f.precipitation_probability, wind: f.wind_speed, gust: f.wind_gust_speed, bearing: f.wind_bearing, hum: f.humidity, cloud: f.cloud_coverage, thunder: f.thunder_probability });
  const [h, d] = await Promise.all([get('hourly').catch(() => []), get('daily').catch(() => [])]);
  const data = { hourly: h.slice(0, 48).map(map), daily: d.slice(0, 10).map(map) };
  if (data.hourly.length || data.daily.length) wxCache = { at: Date.now(), data };
  return data;
}
async function calendar() { return withSports(await calendar0()); }
// Nästa match per sensor som kalenderhändelse, byggs vid varje anrop så att resultat under match är färska
function withSports(data) { const d0 = localStart('day').t; return withSportsIn(data, d0, d0 + data.days * 864e5); }
function withSportsRange(data) { return withSportsIn(data, Date.UTC(data.y, data.m - 1, 1) - 8 * 864e5, Date.UTC(data.y, data.m, 1) + 15 * 864e5); }
function withSportsIn(data, from, until) {
  if (!SPORT_CFG || !SPORT_IDS.size) return data;
  const id = 'sport.' + String(SPORT_CFG.name || 'lag').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const dl = localStart('day').t, d0 = Math.max(from, dl), ev = [];
  for (const sc of SPORT_CFG.sensors) {
    const s = SPORT.get(sc.entity), a = s && s.attributes; if (!a || !a.date) continue;
    const t = Date.parse(a.date); if (!Number.isFinite(t) || t > until || t < d0) continue;
    const st = String(a.state || s.state || '').toUpperCase();
    const us = String(a.team_name || ''), them = String(a.opponent_name || ''), home = a.team_homeaway !== 'away';
    const [h, aw] = home ? [us, them] : [them, us];
    const [hs, as] = home ? [a.team_score, a.opponent_score] : [a.opponent_score, a.team_score];
    const score = st === 'IN' || st === 'POST' ? ` ${hs ?? 0}–${as ?? 0} ` : ' – ';
    const extra = st === 'IN' ? ' · pågår' + (a.clock ? ' ' + String(a.clock).slice(0, 12) : '') : st === 'POST' ? ' · slut' : (a.venue ? ' · ' + String(a.venue).slice(0, 60) : '');
    const logo = k => `/api/sport_img?e=${encodeURIComponent(sc.entity)}&k=${k}`;
    ev.push({ cal: id, title: (h + score + aw).slice(0, 120), all_day: false, start: new Date(t).toISOString(), end: new Date(Math.min(t + 2 * 3600e3, dl + Math.floor((t - dl) / 864e5 + 1) * 864e5 - 60e3)).toISOString(), // slutar senast samma dag
      location: String(sc.label || a.league || '').slice(0, 40) + extra, logos: home ? [logo('team'), logo('opponent')] : [logo('opponent'), logo('team')] });
  }
  if (!ev.length) return data;
  return { ...data, calendars: [...data.calendars, { entity: id, name: SPORT_CFG.name || 'Sport', color: SPORT_CFG.color || 'red' }],
    events: [...data.events, ...ev].sort((x, y) => String(x.start).localeCompare(String(y.start))) };
}
// Månadsvy (Patrik 2026-11-20): alla kalendrar för en hel månad plus en vecka före och två efter (rutnätet visar hela veckor)
const monthCache = new Map();
async function calendarMonth(y, m) {
  y = Number(y); m = Number(m);
  const nowY = new Date().getFullYear();
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12 || Math.abs(y - nowY) > 2) throw Object.assign(new Error('Fel månad'), { code: 400 });
  const key = y + '-' + m, hit = monthCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.data;
  const start = new Date(Date.UTC(y, m - 1, 1) - 8 * 864e5).toISOString(), end = new Date(Date.UTC(y, m, 1) + 15 * 864e5).toISOString();
  const events = [], errors = [];
  await Promise.all([...CAL_IDS].map(id => calEvents(id, start, end).then(ev => events.push(...ev)).catch(e => errors.push(e.message))));
  const base = { days: 0, calendars: (CAL.calendars || []).filter(c => CAL_IDS.has(c.entity)).map(c => ({ entity: c.entity, name: c.name || c.entity, color: c.color || 'blue' })),
    namedays: CAL.namedays || null, events: events.sort((a, b) => String(a.start).localeCompare(String(b.start))), errors, y, m };
  if (!errors.length || events.length) { monthCache.set(key, { at: Date.now(), data: base }); if (monthCache.size > 8) monthCache.delete(monthCache.keys().next().value); }
  return base;
}
async function calendar0() {
  if (calCache && Date.now() - calCache.at < 5 * 60 * 1000) return calCache.data;
  const days = Math.max(1, Math.min(31, Number(CAL.days) || 14));
  const t0 = localStart('day').t, start = new Date(t0).toISOString(), end = new Date(t0 + days * 864e5).toISOString();
  const events = [], errors = [];
  await Promise.all([...CAL_IDS].map(id => calEvents(id, start, end).then(ev => events.push(...ev)).catch(e => errors.push(e.message))));
  let forecast = [];
  if (CAL.weather && ID_RE.test(CAL.weather)) {
    try {
      const r = await haCall({ type: 'call_service', domain: 'weather', service: 'get_forecasts', service_data: { type: 'daily' },
        target: { entity_id: CAL.weather }, return_response: true });
      forecast = ((((r || {}).response || {})[CAL.weather] || {}).forecast || []).slice(0, days)
        .map(f => ({ t: f.datetime, cond: f.condition, hi: f.temperature, lo: f.templow, rain: f.precipitation }));
    } catch (e) { errors.push('Väder: ' + e.message); }
  }
  // Soptunnor: nästa tömning per tunna, sökt längre fram än kalenderns dagar (Patrik 2026-11-20)
  let bins = null;
  const B = CAL.bins;
  if (B && ID_RE.test(B.calendar || '') && Array.isArray(B.items)) {
    try {
      const bd = Math.max(7, Math.min(120, Number(B.days) || 45));
      const ev = await calEvents(B.calendar, start, new Date(t0 + bd * 864e5).toISOString());
      bins = B.items.map(it => {
        const m = String(it.match || '').toLowerCase(), hit = m && ev.filter(e => e.title.toLowerCase().includes(m)).sort((a, b) => String(a.start).localeCompare(String(b.start)))[0];
        return { name: String(it.name || ''), next: hit ? hit.start : null };
      });
    } catch (e) { errors.push('Soptunnor: ' + e.message); }
  }
  const data = { days, calendars: (CAL.calendars || []).filter(c => CAL_IDS.has(c.entity)).map(c => ({ entity: c.entity, name: c.name || c.entity, color: c.color || 'blue' })),
    namedays: CAL.namedays || null, events: events.sort((a, b) => String(a.start).localeCompare(String(b.start))), forecast, bins, errors };
  if (!errors.length || events.length) calCache = { at: Date.now(), data };
  return data;
}

// ---------- Layout (husvyn) ----------
function validLayout(l) {
  if (!l || typeof l !== 'object' || Array.isArray(l)) return false;
  const num = v => typeof v === 'number' && Number.isFinite(v) && v >= -50 && v <= 150;
  const pt = p => Array.isArray(p) && p.length === 2 && p.every(num);
  const size = v => v == null || (typeof v === 'number' && Number.isFinite(v) && v >= 0.5 && v <= 1.7); // storlek per ruta (0.78.0)
  for (const b of Object.values(l.boxes || {})) {
    if (!b || !num(b.x) || !num(b.y) || !size(b.s)) return false;
    if (b.anchor != null && !pt(b.anchor)) return false;
  }
  for (const h of Object.values(l.hotspots || {})) {
    if (!h || !Array.isArray(h.points) || h.points.length > 60 || !h.points.every(pt)) return false;
  }
  if (l.locks != null) {
    if (typeof l.locks !== 'object' || Array.isArray(l.locks) || Object.keys(l.locks).length > 20) return false;
    for (const [k, p] of Object.entries(l.locks)) if (!/^lock\.[a-z0-9_]+$/.test(k) || !pt(p)) return false;
  }
  if (l.title != null) {
    const t = l.title;
    if (!t || typeof t !== 'object' || Array.isArray(t) || Object.keys(t).some(k => !['x', 'y', 'hide'].includes(k))) return false;
    if ((t.x != null && !num(t.x)) || (t.y != null && !num(t.y)) || (t.hide != null && typeof t.hide !== 'boolean')) return false;
  }
  if (l.views != null) {
    // egna platser per layout: { band|four: { ruta: { x, y } } }
    if (typeof l.views !== 'object' || Array.isArray(l.views) || Object.keys(l.views).some(k => !['band', 'four'].includes(k))) return false;
    for (const v of Object.values(l.views)) {
      if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length > 30) return false;
      for (const [k, b] of Object.entries(v)) if (!/^[a-z0-9]{1,12}$/.test(k) || !b || typeof b !== 'object' || Object.keys(b).some(q => !['x', 'y', 's'].includes(q)) || !num(b.x) || !num(b.y) || !size(b.s)) return false;
    }
  }
  if (l.temps != null) {
    if (typeof l.temps !== 'object' || Array.isArray(l.temps) || Object.keys(l.temps).length > 40) return false;
    for (const [k, p] of Object.entries(l.temps)) if (!/^sensor\.[a-z0-9_]+$/.test(k) || !pt(p)) return false;
  }
  return true;
}
// Planritningen: markörer {entitet: [x, y]} i procent, bara entiteter som sajten redan får visa
const PLAN_FILE = join(DATA_DIR, 'plan.json');
function validPlan(p) {
  if (!p || typeof p !== 'object' || !p.markers || typeof p.markers !== 'object' || Array.isArray(p.markers)) return false;
  const e = Object.entries(p.markers); if (e.length > 300) return false;
  if (p.v !== undefined && !(Number.isInteger(p.v) && p.v >= 1 && p.v <= 99)) return false;
  const ok = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
  return e.every(([k, v]) => /^(light|switch|sensor|binary_sensor|climate|fan|lock)\.[a-z0-9_]+$/.test(k) && ALLOWED.has(k) && Array.isArray(v) && v.length === 2 && v.every(ok));
}
// Inställningar som gäller alla skärmar (data/settings.json). Bara kända nycklar med giltiga värden sparas.
const SETTINGS_FILE = join(DATA_DIR, 'settings.json');
const SETTINGS_DEF = {
  value_colors: { type: 'bool', def: true }, solar_shimmer: { type: 'bool', def: true }, effects: { type: 'bool', def: true }, kiosk_people: { type: 'bool', def: true }, menu_icons: { type: 'bool', def: false }, weather_fx: { type: 'bool', def: true }, box_pills: { type: 'bool', def: false }, box_layout: { type: 'pick', def: 'standard', opts: ['standard', 'band', 'four'] },
  house_low_kw: { type: 'num', def: 1, min: 0, max: 50 }, house_high_kw: { type: 'num', def: 3, min: 0, max: 50 }, house_max_kw: { type: 'num', def: 6, min: 0, max: 50 },
  import_high_kw: { type: 'num', def: 2, min: 0, max: 50 }, import_max_kw: { type: 'num', def: 5, min: 0, max: 50 },
  // dolda mediaenheter (Patrik 2026-11-20): bara entiteter från house.media i config
  media_hidden: { type: 'ids', def: [] },
  // matcher som tagits bort från översikten (Team Tracker event_id), Patrik 2026-11-20
  match_hidden: { type: 'evs', def: [] },
};
function cleanSettings(o) {
  const out = {};
  for (const [k, d] of Object.entries(SETTINGS_DEF)) {
    const v = o && o[k];
    if (d.type === 'bool' && typeof v === 'boolean') out[k] = v;
    if (d.type === 'pick' && d.opts.includes(v)) out[k] = v;
    if (d.type === 'num' && typeof v === 'number' && Number.isFinite(v) && v >= d.min && v <= d.max) out[k] = Math.round(v * 10) / 10;
    if (d.type === 'ids' && Array.isArray(v)) {
      const M = (CONFIG.house && CONFIG.house.media) || {}, ok = new Set([...(M.players || []), ...(M.groups || []), ...((M.ma && M.ma.players) || []), ...((M.ma && M.ma.groups) || [])].map(p => p.entity));
      out[k] = [...new Set(v.filter(x => typeof x === 'string' && ok.has(x)))].slice(0, 100);
    }
    if (d.type === 'evs' && Array.isArray(v)) out[k] = [...new Set(v.filter(x => typeof x === 'string' && /^[0-9]{1,15}$/.test(x)))].slice(-30);
  }
  return out;
}
async function readSettings() {
  const def = Object.fromEntries(Object.entries(SETTINGS_DEF).map(([k, d]) => [k, d.def]));
  try { return { ...def, ...cleanSettings(JSON.parse(await readFile(SETTINGS_FILE, 'utf8'))) }; } catch { return def; }
}
async function readBody(req, max = 64 * 1024) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > max) throw Object.assign(new Error('För stor'), { code: 413 }); chunks.push(c); }
  return Buffer.concat(chunks).toString('utf8');
}

// ---------- Styrning (bara luftvärmepumpen, bara vitlistade åtgärder) ----------
const HP = CONFIG.heatpump || {};
const ctlLog = [];
const STOVE = CONFIG.house && CONFIG.house.stove, stovePrev = {};
const LIGHTS = CONFIG.house && CONFIG.house.lights, CHORES = CONFIG.house && CONFIG.house.chores, VAC = CONFIG.house && CONFIG.house.vacuum;
const ALARM = CONFIG.house && CONFIG.house.alarm && CONFIG.house.alarm.controls ? CONFIG.house.alarm : null;
const ALARM_MODES = ['arm_home', 'arm_away', 'arm_night', 'arm_vacation'];
// fel kod: efter 3 fel inom 10 min spärras larmet från kiosken i 5 min (koden loggas aldrig)
const alarmFails = []; let alarmLockUntil = 0;
const MCFG = CONFIG.house && CONFIG.house.media;
const MEDIA = MCFG && MCFG.controls ? { controls: true, media: [...MCFG.players, ...(MCFG.groups || [])].map(p => p.entity) } : null;
// Radio: bara stationer som står i config, och bara högtalare/grupper (inte tv) från config
const MEDIA_TARGETS = new Set(MCFG ? [...MCFG.players.filter(p => !p.tv), ...(MCFG.groups || [])].map(p => p.entity) : []);
// Music Assistant: bibliotek, sökning och uppspelning på MA:s egna spelare (Patrik 2026-11-20)
const MA = MCFG && MCFG.ma && MCFG.ma.entry ? MCFG.ma : null;
const MA_TARGETS = new Set(MA ? [...(MA.players || []), ...(MA.groups || [])].map(p => p.entity) : []);
const MA_TYPES = ['track', 'album', 'artist', 'playlist', 'radio'];
const MA_URI = /^[a-z0-9]+(--[A-Za-z0-9]+)?:\/\/[A-Za-z0-9_.\/%:=?&+-]{1,300}$/;
const maCache = new Map();
// Omslagsbilder: sidans CSP tillåter bara egna bilder, så servern hämtar dem. Bara adresser som MA själv
// har gett oss (id -> url) går att hämta, så det går inte att be servern hämta godtyckliga adresser.
const maImgUrl = new Map(), maImgCache = new Map(); let maImgBusy = 0;
function maImgId(u) {
  if (typeof u !== 'string' || !/^https?:\/\/[^\s]{1,600}$/.test(u)) return null;
  if (/\/imageproxy\//.test(u)) u = u.replace(/([?&])size=\d+/, '$1size=256');
  const id = createHash('sha1').update(u).digest('hex').slice(0, 20);
  if (!maImgUrl.has(id)) { if (maImgUrl.size > 5000) maImgUrl.delete(maImgUrl.keys().next().value); maImgUrl.set(id, u); }
  return '/api/music/img?id=' + id;
}
async function maImage(res, id) {
  const u = maImgUrl.get(id || '');
  if (!u) throw Object.assign(new Error('Okänd bild'), { code: 404 });
  let c = maImgCache.get(id);
  if (!c) {
    if (maImgBusy >= 6) throw Object.assign(new Error('Upptaget, försök igen'), { code: 429 });
    c = {}; maImgBusy++;
    c.p = fetch(u, { signal: AbortSignal.timeout(8000), redirect: 'follow' })
      .then(async r => {
        const type = r.headers.get('content-type') || '';
        if (!r.ok || !/^image\/(jpeg|png|webp|gif)/.test(type)) throw new Error('ingen bild');
        const body = Buffer.from(await r.arrayBuffer()); if (body.length > 1500000) throw new Error('för stor');
        c.type = type; c.body = body;
      }).finally(() => { maImgBusy--; c.p = null; });
    maImgCache.set(id, c);
    if (maImgCache.size > 400) maImgCache.delete(maImgCache.keys().next().value);
  }
  if (c.p) { try { await c.p; } catch { maImgCache.delete(id); throw Object.assign(new Error('Kunde inte hämta bilden'), { code: 404 }); } }
  res.writeHead(200, { ...SEC, 'Content-Type': c.type, 'Cache-Control': 'private, max-age=86400', 'Content-Length': c.body.length });
  res.end(c.body);
}
function maItem(x) {
  const img = maImgId(x.image);
  const by = (x.artists || []).map(a => a.name).filter(Boolean).join(', ');
  return { uri: x.uri, name: x.name, type: x.media_type, img, by, fav: !!x.favorite };
}
async function maService(service, data) {
  const r = await haCall({ type: 'call_service', domain: 'music_assistant', service, service_data: { config_entry_id: MA.entry, ...data }, return_response: true }, 20000);
  return (r && r.response) || {};
}
async function maLibrary(type) {
  if (!MA || !['playlist', 'radio'].includes(type)) throw Object.assign(new Error('Okänd typ'), { code: 400 });
  const hit = maCache.get(type); if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
  const r = await shared('ma|' + type, () => maService('get_library', { media_type: type, limit: 300, order_by: type === 'playlist' ? 'last_played_desc' : 'name' }));
  const items = (r.items || []).filter(x => MA_URI.test(x.uri || '')).map(maItem);
  if (type === 'playlist') items.reverse(); // Patrik 2026-11-20: spellistorna i omvänd ordning mot tidigare
  const data = { items };
  maCache.set(type, { at: Date.now(), data });
  return data;
}
async function maSearch(q) {
  if (!MA) throw Object.assign(new Error('Music Assistant saknas'), { code: 404 });
  q = String(q || '').trim().slice(0, 80); if (!q) return { items: [] };
  const r = await maService('search', { name: q, media_type: MA_TYPES, limit: 6 });
  const order = { artists: 'artist', tracks: 'track', albums: 'album', playlists: 'playlist', radio: 'radio' };
  const groups = {};
  for (const k of Object.keys(order)) groups[order[k]] = (r[k] || []).filter(x => MA_URI.test(x.uri || '')).map(maItem);
  return { q, groups };
}
const COVER_CMD = { open: 'open_cover', close: 'close_cover', stop: 'stop_cover' };
const VAC_CMD = ['return_to_base', 'pause', 'stop', 'locate'];
const MEDIA_CMD = ['media_play_pause', 'media_next_track', 'media_previous_track', 'volume_up', 'volume_down', 'turn_off', 'turn_on', 'media_stop'];
async function control(body) {
  // Sidor med egen styrning (FTX, laddbox, bilen, spabad, varmvatten): bara entiteter som står i respektive vitlista
  const PAGES = [CONFIG.ftx, CONFIG.charger, CONFIG.battery, CONFIG.car, CONFIG.spa, CONFIG.water, CONFIG.radiators, CONFIG.house && CONFIG.house.door, CONFIG.house && CONFIG.house.lights, CONFIG.house && CONFIG.house.vacuum, MEDIA].filter(x => x && x.controls);
  const allow = k => new Set(PAGES.flatMap(x => [...(x[k] || []), ...(k === 'numbers' && x.setpoint ? [x.setpoint] : [])]));
  const { action: act0, entity: ent0 } = body || {};
  const ftxOk = (act0 === 'toggle' && allow('toggles').has(ent0)) || (act0 === 'number' && allow('numbers').has(ent0)) || (act0 === 'select' && allow('selects').has(ent0))
    || (act0 === 'script' && allow('scripts').has(ent0)) || (act0 === 'lock' && allow('locks').has(ent0))
    || ((act0 === 'climate_mode' || act0 === 'climate_temp') && allow('climates').has(ent0))
    || (act0 === 'cover' && allow('covers').has(ent0)) || (['media', 'media_vol', 'media_mute', 'media_source'].includes(act0) && allow('media').has(ent0))
    || (act0 === 'radio' && !!MEDIA)
    || (act0 === 'music' && !!(MEDIA && MA))
    || (act0 === 'vacuum' && !!(VAC && VAC.controls && VAC.entity === ent0))
    || (act0 === 'lights_off' && !!(LIGHTS && LIGHTS.controls && LIGHTS.all_off)) || (act0 === 'chore' && !!(CHORES && CHORES.controls && CHORES.script))
    || (act0 === 'alarm' && !!(ALARM && ALARM.entity === ent0))
    || (act0 === 'stove' && !!(STOVE && STOVE.controls && (STOVE.fans || []).length))
    || (act0 === 'button' && allow('buttons').has(ent0))
    || (act0 === 'time' && allow('times').has(ent0))
    || (act0 === 'vacuum_fan' && !!(VAC && VAC.controls && VAC.fan && VAC.entity === ent0));
  const hpOk = !!(HP.controls && HP.climate);
  if (!ftxOk && !hpOk) throw Object.assign(new Error('Styrning är avstängd'), { code: 403 });
  const now = Date.now();
  while (ctlLog.length && now - ctlLog[0] > 60000) ctlLog.shift();
  if (ctlLog.length >= 20) throw Object.assign(new Error('För många kommandon, vänta en minut'), { code: 429 });
  const { action, value, entity } = body || {};
  const cl = states.get(HP.climate), a = (cl && cl.attributes) || {};
  const inList = (list, v) => Array.isArray(list) && typeof v === 'string' && list.includes(v);
  let call;
  if (!hpOk && !ftxOk) call = null;
  else if (hpOk && action === 'hvac_mode' && inList(a.hvac_modes, value)) call = ['climate', 'set_hvac_mode', HP.climate, { hvac_mode: value }];
  else if (hpOk && action === 'fan_mode' && inList(a.fan_modes, value)) call = ['climate', 'set_fan_mode', HP.climate, { fan_mode: value }];
  else if (hpOk && action === 'swing_mode' && inList(a.swing_modes, value)) call = ['climate', 'set_swing_mode', HP.climate, { swing_mode: value }];
  else if (hpOk && action === 'preset_mode' && inList(a.preset_modes, value)) call = ['climate', 'set_preset_mode', HP.climate, { preset_mode: value }];
  else if (hpOk && action === 'temperature' && typeof value === 'number' && Number.isFinite(value)) {
    const lo = a.min_temp ?? 10, hi = a.max_temp ?? 30, step = a.target_temp_step || 0.5;
    if (value < lo || value > hi || Math.abs(value / step - Math.round(value / step)) > 1e-6) throw Object.assign(new Error('Ogiltig temperatur'), { code: 400 });
    call = ['climate', 'set_temperature', HP.climate, { temperature: value }];
  } else if (action === 'toggle' && (ftxOk || (HP.controls && (HP.toggles || []).includes(entity))) && typeof value === 'boolean') {
    call = [entity.split('.')[0], value ? 'turn_on' : 'turn_off', entity, {}];
  } else if (action === 'number' && ftxOk && typeof value === 'number' && Number.isFinite(value)) {
    const s = states.get(entity), at = (s && s.attributes) || {};
    const lo = Number(at.min), hi = Number(at.max), step = Number(at.step) || 1;
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || value < lo || value > hi || Math.abs((value - lo) / step - Math.round((value - lo) / step)) > 1e-6)
      throw Object.assign(new Error('Ogiltigt värde'), { code: 400 });
    // sidor kan snäva in intervallet (t.ex. batteriets lägsta urladdningsnivå)
    const lim = PAGES.map(x => x.limits && x.limits[entity]).find(Array.isArray);
    if (lim && (value < lim[0] || value > lim[1])) throw Object.assign(new Error(`Tillåtet är ${lim[0]}–${lim[1]}`), { code: 400 });
    call = [entity.split('.')[0], 'set_value', entity, { value }];
  } else if (action === 'select' && (ftxOk || (HP.controls && (HP.selects || []).includes(entity)))) {
    const s = states.get(entity);
    if (!s || !inList(s.attributes.options, value)) throw Object.assign(new Error('Ogiltigt val'), { code: 400 });
    call = [entity.split('.')[0], 'select_option', entity, { option: value }];
  } else if (action === 'time' && ftxOk) {
    // avresetider hos Tibber: "HH:MM", eller tom sträng som tar bort tiden (integrationen räknar 00:00 som ingen tid)
    const s = states.get(entity);
    if (!s || s.state === 'unavailable') throw Object.assign(new Error('Tiden går inte att ändra just nu'), { code: 400 });
    if (typeof value !== 'string' || value === '00:00' || !/^(([01]\d|2[0-3]):[0-5]\d)?$/.test(value)) throw Object.assign(new Error('Ogiltig tid'), { code: 400 });
    call = ['time', 'set_value', entity, { time: (value || '00:00') + ':00' }];
  } else if (action === 'script' && ftxOk) {
    // skript körs via script.turn_on; ev. variabler kommer från config, aldrig från webbläsaren
    const page = PAGES.find(x => (x.scripts || []).includes(entity)), vars = (page && page.script_vars && page.script_vars[entity]) || null;
    call = ['script', 'turn_on', entity, vars ? { variables: vars } : {}];
  } else if (action === 'lock' && ftxOk && (value === 'lock' || value === 'unlock')) {
    const page = PAGES.find(x => (x.locks || []).includes(entity));
    if (value === 'unlock' && !(page && page.allow_unlock === true)) throw Object.assign(new Error('Upplåsning är avstängd i config'), { code: 403 });
    call = ['lock', value, entity, {}];
  }
  else if (ftxOk && (action === 'climate_mode' || action === 'climate_temp')) {
    // termostat på en sida (t.ex. spabadet): läge och temperatur kontrolleras mot entitetens egna gränser
    const s = states.get(entity), at = (s && s.attributes) || {};
    if (action === 'climate_mode') {
      if (!inList(at.hvac_modes, value)) throw Object.assign(new Error('Ogiltigt läge'), { code: 400 });
      call = ['climate', 'set_hvac_mode', entity, { hvac_mode: value }];
    } else {
      const lo = Number(at.min_temp), hi = Number(at.max_temp), step = Number(at.target_temp_step) || 1;
      if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isFinite(lo) || !Number.isFinite(hi) || value < lo || value > hi || Math.abs(value / step - Math.round(value / step)) > 1e-6)
        throw Object.assign(new Error('Ogiltig temperatur'), { code: 400 });
      call = ['climate', 'set_temperature', entity, { temperature: value }];
    }
  }
  else if (action === 'cover' && ftxOk && COVER_CMD[value]) call = ['cover', COVER_CMD[value], entity, {}];
  else if (action === 'vacuum' && ftxOk && VAC_CMD.includes(value)) call = ['vacuum', value, entity, {}];
  else if (action === 'vacuum_fan' && ftxOk) {
    // sugkraft: bara de lägen dammsugaren själv anger
    const s = states.get(entity);
    if (!s || !inList(s.attributes.fan_speed_list, value)) throw Object.assign(new Error('Ogiltig sugkraft'), { code: 400 });
    call = ['vacuum', 'set_fan_speed', entity, { fan_speed: value }];
  }
  else if (action === 'button' && ftxOk) call = ['button', 'press', entity, {}];
  else if (action === 'media' && ftxOk && MEDIA_CMD.includes(value)) call = ['media_player', value, entity, {}];
  // Spelarpopupen (Patrik 2026-11-20): volym 0–100 %, ljud av/på och källa ur spelarens egen lista
  else if (action === 'media_vol' && ftxOk && typeof value === 'number' && value >= 0 && value <= 1) call = ['media_player', 'volume_set', entity, { volume_level: Math.round(value * 100) / 100 }];
  else if (action === 'media_mute' && ftxOk && typeof value === 'boolean') call = ['media_player', 'volume_mute', entity, { is_volume_muted: value }];
  else if (action === 'media_source' && ftxOk && typeof value === 'string' && ((states.get(entity) || {}).attributes || {}).source_list && states.get(entity).attributes.source_list.includes(value)) call = ['media_player', 'select_source', entity, { source: value }];
  else if (action === 'radio' && ftxOk) {
    const v = value || {}, stn = (MCFG.stations || []).find(x => x.id === v.station);
    const to = Array.isArray(v.targets) ? [...new Set(v.targets)] : [];
    if (!stn || !to.length || to.length > 20 || !to.every(t => MEDIA_TARGETS.has(t))) throw Object.assign(new Error('Ogiltig station eller högtalare'), { code: 400 });
    call = ['media_player', 'play_media', to, { media_content_id: stn.url, media_content_type: 'music' }];
  }
  else if (action === 'music' && ftxOk) {
    // Music Assistant: URI från MA (eller en radiostation i config), bara MA-spelare från config
    const v = value || {}, to = Array.isArray(v.targets) ? [...new Set(v.targets)] : [];
    const stn = (MCFG.stations || []).find(x => x.url === v.uri);
    if (typeof v.uri !== 'string' || !(MA_URI.test(v.uri) || stn) || !MA_TYPES.includes(v.type) || !to.length || to.length > 20 || !to.every(t => MA_TARGETS.has(t)))
      throw Object.assign(new Error('Ogiltigt val'), { code: 400 });
    call = ['music_assistant', 'play_media', to, { media_id: v.uri, media_type: v.type, enqueue: 'replace' }];
  }
  else if (action === 'lights_off' && ftxOk) {
    // släck alla: bara lamporna i house.lights.toggles
    call = ['light', 'turn_off', LIGHTS.toggles.filter(x => x.startsWith('light.')), {}];
  } else if (action === 'chore' && ftxOk) {
    // barnens sysslor: barn och syssla måste finnas i config, skriptet är fast
    const v = value || {}, kid = (CHORES.kids || []).find(k => k.id === v.barn), ch = (CHORES.chores || []).find(c => c.id === v.syssla);
    if (!kid || !ch) throw Object.assign(new Error('Okänd syssla'), { code: 400 });
    call = ['script', 'turn_on', CHORES.script, { variables: { barn: kid.id, syssla: ch.id } }];
  } else if (action === 'alarm' && ftxOk) {
    // larm: läget måste stå i config, koden skickas vidare till HA som kontrollerar den
    if (now < alarmLockUntil) throw Object.assign(new Error('För många fel koder, vänta några minuter'), { code: 429 });
    const v = value || {}, mode = v.mode, code = v.code == null ? '' : String(v.code);
    const okMode = (mode === 'disarm' && ALARM.allow_disarm === true) || (ALARM_MODES.includes(mode) && (ALARM.modes || []).includes(mode));
    if (!okMode) throw Object.assign(new Error('Läget är inte tillåtet'), { code: 403 });
    if ((code && !/^\d+$/.test(code)) || code.length > (ALARM.code_max_len || 12)) throw Object.assign(new Error('Ogiltig kod'), { code: 400 });
    call = ['alarm_control_panel', 'alarm_' + mode, entity, code ? { code } : {}];
  }
  else if (action === 'stove' && ftxOk) call = stoveCall(value || {});
  if (!call) throw Object.assign(new Error('Åtgärden är inte tillåten'), { code: 400 });
  ctlLog.push(now);
  const [domain, service, entity_id, service_data] = call;
  if (domain === 'alarm_control_panel') {
    try { await haCall({ type: 'call_service', domain, service, service_data, target: { entity_id } }); }
    catch (e) {
      while (alarmFails.length && now - alarmFails[0] > 600000) alarmFails.shift();
      alarmFails.push(now); if (alarmFails.length >= 3) { alarmLockUntil = now + 300000; alarmFails.length = 0; }
      console.log(`Styrning: ${domain}.${service} ${entity_id} misslyckades`);
      throw Object.assign(new Error(/code/i.test(e.message) ? 'Fel kod' : e.message), { code: 400 });
    }
    alarmFails.length = 0;
    console.log(`Styrning: ${domain}.${service} ${entity_id}`);
    return { ok: true };
  }
  await haCall({ type: 'call_service', domain, service, service_data, target: { entity_id } });
  console.log(`Styrning: ${domain}.${service} ${entity_id} ${JSON.stringify(service_data)}`);
  // följdanrop, t.ex. riktning på takfläkten efter att den startat (som kaminkortet)
  for (const [d2, s2, e2, sd2] of call[4] || []) {
    await new Promise(r => setTimeout(r, 1500));
    await haCall({ type: 'call_service', domain: d2, service: s2, service_data: sd2, target: { entity_id: e2 } });
    console.log(`Styrning: ${d2}.${s2} ${e2} ${JSON.stringify(sd2)}`);
  }
  return { ok: true };
}

// Kaminens fläktar, samma beteende som kaminkortet i HA. Bara fläktar som står i house.stove.fans.
function stoveCall(v) {
  const fans = STOVE.fans || [], f = fans.find(x => x.entity === v.entity), op = v.op;
  const st = id => states.get(id), on = x => { const s = st(x.entity); return !!s && (x.entity.startsWith('climate.') ? s.state === (x.hvac_mode || 'fan_only') : s.state === 'on'); };
  const dirAfter = x => x.direction === 'reverse' || x.direction === 'forward' ? [['fan', 'set_direction', x.entity, { direction: x.direction }]] : [];
  if (op === 'pause' || op === 'resume') {
    if (!STOVE.pause_script) return null;
    if (op === 'resume') return ['script', 'turn_on', STOVE.pause_script, { variables: { resume: true } }];
    const entities = [], climates = [];
    for (const x of fans) if (on(x)) {
      if (x.entity.startsWith('climate.')) climates.push({ entity_id: x.entity, pause_mode: stovePrev[x.entity] || x.return_mode || 'heat' });
      else entities.push(x.entity);
    }
    if (!entities.length && !climates.length) return null;
    return ['script', 'turn_on', STOVE.pause_script, { variables: { entities, climates, minutes: STOVE.pause_minutes || 45 } }];
  }
  if (!f) return null;
  const s = st(f.entity), dom = f.entity.split('.')[0], at = (s && s.attributes) || {};
  if (!s || s.state === 'unavailable') throw Object.assign(new Error('Fläkten svarar inte'), { code: 400 });
  if (op === 'toggle' && typeof v.on === 'boolean') {
    if (dom === 'climate') {
      const target = f.hvac_mode || 'fan_only';
      if (v.on) { if (s.state !== target && s.state !== 'unknown') stovePrev[f.entity] = s.state; return ['climate', 'set_hvac_mode', f.entity, { hvac_mode: target }]; }
      const back = stovePrev[f.entity] && (at.hvac_modes || []).includes(stovePrev[f.entity]) ? stovePrev[f.entity] : (f.return_mode || 'heat');
      return ['climate', 'set_hvac_mode', f.entity, { hvac_mode: back }];
    }
    if (dom === 'fan' && v.on) return ['fan', 'turn_on', f.entity, {}, s.state === 'on' ? [] : dirAfter(f)];
    if (dom === 'fan' || dom === 'switch') return [dom, v.on ? 'turn_on' : 'turn_off', f.entity, {}];
    return null;
  }
  if (op === 'speed' && dom === 'fan' && typeof v.pct === 'number') {
    const step = Number(at.percentage_step) || 1, pct = Math.round(v.pct);
    if (pct < 0 || pct > 100 || Math.abs(pct / step - Math.round(pct / step)) > 0.05) throw Object.assign(new Error('Ogiltig hastighet'), { code: 400 });
    if (pct === 0) return ['fan', 'turn_off', f.entity, {}];
    if (s.state !== 'on') return ['fan', 'turn_on', f.entity, { percentage: pct }, dirAfter(f)];
    return ['fan', 'set_percentage', f.entity, { percentage: pct }];
  }
  if (op === 'fanmode' && dom === 'climate' && Array.isArray(at.fan_modes) && at.fan_modes.includes(v.mode))
    return ['climate', 'set_fan_mode', f.entity, { fan_mode: v.mode }];
  return null;
}

// ---------- Teman ----------
// Inbyggda teman ligger i public/themes/*.json, egna sparas i data/themes/*.json (inget bygge behövs).
// Ett tema är bara färger: vitlistade variabelnamn och färgvärden som kontrolleras strikt.
const THEME_VARS = ['bg', 'panel', 'panel2', 'line', 'line2', 'text', 'muted', 'dim', 'sage', 'orange', 'gold', 'blue', 'red'];
const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$/;
const THEME_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
function cleanTheme(t, id, builtin) {
  if (!t || typeof t !== 'object') return null;
  const vars = {};
  for (const k of THEME_VARS) if (typeof (t.vars || {})[k] === 'string' && COLOR_RE.test(t.vars[k].trim())) vars[k] = t.vars[k].trim();
  return { id, name: String(t.name || id).slice(0, 40), scheme: t.scheme === 'light' ? 'light' : 'dark', builtin, vars };
}
async function readThemes(dir, builtin) {
  let files = [];
  try { files = (await readdir(dir)).filter(f => f.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const f of files.sort()) {
    const id = f.slice(0, -5); if (!THEME_ID_RE.test(id)) continue;
    try { const t = cleanTheme(JSON.parse(await readFile(join(dir, f), 'utf8')), id, builtin); if (t) out.push(t); } catch {}
  }
  return out;
}
async function listThemes() {
  const builtin = await readThemes(join(PUBLIC, 'themes'), true), own = await readThemes(THEME_DIR, false);
  const ids = new Set(builtin.map(t => t.id));
  let def = 'standard';
  try { const d = JSON.parse(await readFile(THEME_DEFAULT, 'utf8')).id; if (THEME_ID_RE.test(d)) def = d; } catch {}
  builtin.sort((a, b) => (a.id === 'standard' ? -1 : b.id === 'standard' ? 1 : 0));
  return { default: def, vars: THEME_VARS, themes: [...builtin, ...own.filter(t => !ids.has(t.id))] };
}
async function themePost(body) {
  const { action, id } = body || {};
  if (typeof id !== 'string' || !THEME_ID_RE.test(id)) throw Object.assign(new Error('Ogiltigt tema-id (a–z, 0–9 och -)'), { code: 400 });
  const builtin = (await readThemes(join(PUBLIC, 'themes'), true)).some(t => t.id === id);
  if (action === 'save') {
    if (builtin) throw Object.assign(new Error('Inbyggda teman kan inte skrivas över, välj ett annat namn'), { code: 400 });
    const t = cleanTheme(body.theme, id, false);
    if (!t || Object.keys(t.vars).length < 5) throw Object.assign(new Error('Temat saknar färger'), { code: 400 });
    if ((await readThemes(THEME_DIR, false)).length >= 50 && !(await readThemes(THEME_DIR, false)).some(x => x.id === id)) throw Object.assign(new Error('Max 50 egna teman'), { code: 400 });
    await mkdir(THEME_DIR, { recursive: true });
    const file = join(THEME_DIR, id + '.json'), tmp = file + '.tmp';
    await writeFile(tmp, JSON.stringify({ name: t.name, scheme: t.scheme, vars: t.vars, saved: new Date().toISOString() }, null, 1));
    await rename(tmp, file);
    return { ok: true };
  }
  if (action === 'delete') {
    if (builtin) throw Object.assign(new Error('Inbyggda teman kan inte tas bort'), { code: 400 });
    try { await unlink(join(THEME_DIR, id + '.json')); } catch {}
    return { ok: true };
  }
  if (action === 'default') {
    const all = await listThemes();
    if (!all.themes.some(t => t.id === id)) throw Object.assign(new Error('Temat finns inte'), { code: 404 });
    await mkdir(DATA_DIR, { recursive: true });
    await writeFile(THEME_DEFAULT, JSON.stringify({ id }));
    return { ok: true };
  }
  throw Object.assign(new Error('Okänd åtgärd'), { code: 400 });
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' };
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'SAMEORIGIN',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'" };

function authOk(req) {
  if (!BASIC_AUTH) return true;
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const a = Buffer.from(Buffer.from(h.slice(6), 'base64').toString()), b = Buffer.from(BASIC_AUTH);
  return a.length === b.length && timingSafeEqual(a, b);
}

function json(res, code, obj) {
  res.writeHead(code, { ...SEC, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

// ---------- Pengar: besparing idag och solens intjäning i år ----------
const TZ = (CONFIG.house && CONFIG.house.time_zone) || 'Europe/Stockholm';
function tzOffset(t) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(t).map(x => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(t / 1000) * 1000;
}
function localStart(kind) { // lokal midnatt idag eller 1 januari, som UTC-tid
  const now = Date.now();
  const d = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now).split('-').map(Number);
  const guess = kind === 'year' ? Date.UTC(d[0], 0, 1) : Date.UTC(d[0], d[1] - 1, d[2]);
  return { t: guess - tzOffset(guess), day: d.join('-'), year: d[0] };
}
// Enheter som dragit mest el idag: enhetslistan i HA:s energipanel, 5-minutersstatistik sedan midnatt,
// kostnad = förbrukning varje femminutersperiod × elpriset (inkl. avgifter) då. Solel räknas som köpt.
let devPrefs = null, devCache = null;
async function devicePrefs() {
  if (devPrefs && Date.now() - devPrefs.at < 30 * 60 * 1000) return devPrefs.list;
  const D = (CONFIG.house || {}).device_costs || {};
  let list = [];
  try {
    const pr = await haCall({ type: 'energy/get_prefs' });
    list = (pr.device_consumption || []).filter(d => d && typeof d.stat_consumption === 'string').map(d => ({ id: d.stat_consumption, name: d.name || '' }));
  } catch (e) { console.warn('Kunde inte läsa energipanelens enheter:', e.message); }
  if (!list.length && Array.isArray(D.devices)) list = D.devices.map(d => ({ id: d.entity, name: d.name || '' }));
  const noName = list.filter(d => !d.name).map(d => d.id);
  if (noName.length) {
    try {
      const md = await haCall({ type: 'recorder/get_statistics_metadata', statistic_ids: noName });
      const nm = new Map((md || []).map(m => [m.statistic_id, m.name]));
      for (const d of list) if (!d.name) d.name = nm.get(d.id) || (states.get(d.id) || {}).attributes?.friendly_name || d.id;
    } catch { for (const d of list) if (!d.name) d.name = d.id; }
  }
  for (const d of list) d.name = String(d.name).replace(/\s+(energi|energy|förbrukad energi)$/i, '').slice(0, 60);
  devPrefs = { at: Date.now(), list };
  return list;
}
function devicesToday() { return shared('devtoday', devicesToday0); }
async function devicesToday0() {
  const today = localStart('day');
  if (devCache && devCache.day === today.day && Date.now() - devCache.at < 3 * 60 * 1000) return devCache.data;
  const D = (CONFIG.house || {}).device_costs || {};
  const priceId = D.price || 'sensor.tibber_elpris_total';
  const list = await devicePrefs();
  const data = { day: today.day, price: priceId, devices: [], updated: Date.now() };
  if (list.length) {
    const r = await haCall({ type: 'recorder/statistics_during_period', start_time: new Date(today.t).toISOString(),
      statistic_ids: [...list.map(d => d.id), priceId], period: '5minute', types: ['change', 'mean'], units: { energy: 'kWh' } });
    const tOf = x => typeof x === 'number' ? x : Date.parse(x);
    const price = new Map((r[priceId] || []).filter(x => x.mean != null).map(x => [tOf(x.start), x.mean]));
    const pts = [...price.keys()].sort((a, b) => a - b);
    const priceAt = t => { if (price.has(t)) return price.get(t); let best = null; for (const k of pts) { if (k <= t) best = price.get(k); else break; } return best ?? (pts.length ? price.get(pts[0]) : null); };
    for (const d of list) {
      let kwh = 0, kr = 0, ok = false;
      for (const row of r[d.id] || []) {
        const v = Number(row.change); if (!Number.isFinite(v) || v < 0 || v > 50) continue; // mätaren nollställd eller hoppade
        ok = true; kwh += v; const p = priceAt(tOf(row.start)); if (p != null) kr += v * p;
      }
      if (ok) data.devices.push({ name: d.name, kwh, kr });
    }
    data.devices.sort((a, b) => b.kwh - a.kwh);
  }
  devCache = { at: Date.now(), day: today.day, data };
  return data;
}
let moneyCache = null;
async function money() {
  const H = CONFIG.house || {};
  const today = localStart('day');
  if (moneyCache && moneyCache.day === today.day && Date.now() - moneyCache.at < 10 * 60 * 1000) return moneyCache.data;
  const data = { day: today.day, base: {}, year: null };
  // Värdet vid midnatt för de löpande sol-sensorerna
  const ids = [H.solar_saving, H.solar_sold].filter(Boolean);
  if (ids.length) {
    try {
      const hs = await haCall({ type: 'history/history_during_period', start_time: new Date(today.t).toISOString(),
        end_time: new Date(today.t + 1000).toISOString(), entity_ids: ids, minimal_response: true, no_attributes: true,
        include_start_time_state: true, significant_changes_only: false });
      for (const id of ids) { const v = parseFloat(((hs[id] || [])[0] || {}).s); if (Number.isFinite(v)) data.base[id] = v; }
    } catch (e) { console.warn('Kunde inte läsa midnattsvärden:', e.message); }
  }
  // Solens intjäning i år: egen användning värderad till månadens snittpris för köpt el + såld el
  const Y = H.year_stats;
  if (Y && Y.pv && Y.grid_in && Y.grid_out && Y.cost && Y.compensation) {
    try {
      const yr = localStart('year');
      const r = await haCall({ type: 'recorder/statistics_during_period', start_time: new Date(yr.t).toISOString(),
        statistic_ids: [Y.pv, Y.grid_in, Y.grid_out, Y.cost, Y.compensation], period: 'month', types: ['change'] });
      const byStart = new Map();
      for (const [key, id] of Object.entries(Y)) for (const row of r[id] || []) {
        const m = byStart.get(row.start) || {}; m[key] = row.change || 0; byStart.set(row.start, m);
      }
      let selfKwh = 0, selfKr = 0, soldKr = 0;
      for (const m of byStart.values()) {
        const self = Math.max(0, (m.pv || 0) - (m.grid_out || 0));
        const price = m.grid_in > 0 ? (m.cost || 0) / m.grid_in : 0;
        selfKwh += self; selfKr += self * price; soldKr += m.compensation || 0;
      }
      data.year = { year: yr.year, self_kwh: selfKwh, self_kr: selfKr, sold_kr: soldKr, total_kr: selfKr + soldKr, months: byStart.size };
    } catch (e) { console.warn('Kunde inte räkna årets intjäning:', e.message); }
  }
  // Förbrukningsprofil: köpt el och såld ersättning per timme de senaste 7 hela dygnen, plus dagens hela timmar.
  // Webbsidan räknar en prognos för resten av dagen med profilen och dagens timpriser.
  if (Y && Y.grid_in && Y.cost) {
    try {
      const DAYS = 7, start = today.t - DAYS * 864e5;
      const sids = [Y.grid_in, Y.cost, Y.compensation].filter(Boolean);
      const r = await haCall({ type: 'recorder/statistics_during_period', start_time: new Date(start).toISOString(),
        statistic_ids: sids, period: 'hour', types: ['change'] });
      const hourOf = t => Number(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(t));
      const z = () => Array(24).fill(0);
      const week = { in: z(), cost: z(), comp: z() }, cnt = z(), todayH = { in: z(), cost: z() }, perDay = {};
      const done = new Set(); let lastEnd = today.t;
      for (const [key, id] of [['in', Y.grid_in], ['cost', Y.cost], ['comp', Y.compensation]]) for (const row of (id && r[id]) || []) {
        const t = typeof row.start === 'number' ? row.start : Date.parse(row.start), v = Number(row.change) || 0, h = hourOf(t);
        if (t >= today.t) { if (todayH[key]) todayH[key][h] += v; if (key === 'in') { done.add(h); lastEnd = Math.max(lastEnd, t + 36e5); } continue; }
        week[key][h] += v; if (key === 'in') cnt[h]++;
        if (key === 'cost' || key === 'comp') { const d = Math.floor((t - start) / 864e5); perDay[d] = (perDay[d] || 0) + (key === 'cost' ? v : -v); }
      }
      const avg = a => a.map((v, h) => cnt[h] ? v / cnt[h] : 0);
      const days = Object.values(perDay);
      data.profile = { days: Math.round(cnt.reduce((a, b) => a + b, 0) / 24), in: avg(week.in), cost: avg(week.cost), comp: avg(week.comp),
        today_in: todayH.in, today_cost: todayH.cost, done: [...done].sort((a, b) => a - b), stats_until: lastEnd,
        day_avg: days.length ? days.reduce((a, b) => a + b, 0) / days.length : null, day_min: days.length ? Math.min(...days) : null, day_max: days.length ? Math.max(...days) : null };
    } catch (e) { console.warn('Kunde inte läsa förbrukningsprofilen:', e.message); }
  }
  moneyCache = { at: Date.now(), day: today.day, data };
  return data;
}

// ---------- Kamerabilder ----------
// Stillbilder hämtas från HA:s camera_proxy med token på serversidan. Bara kameror i house.cameras
// och dammsugarens karta. Varje bild sparas en kort stund, så flera skärmar delar på samma hämtning.
const CAM_CFG = (CONFIG.house && CONFIG.house.cameras) || {};
const CAMS = new Set([...(CAM_CFG.list || []).map(c => c.entity), CAM_CFG.person_alert && CAM_CFG.person_alert.camera, VAC && VAC.map].filter(Boolean));
const camCache = new Map(); let camBusy = 0;
const CAM_TTL = 900, CAM_MAX = 4;
async function cameraImage(res, entity, w) {
  if (!CAMS.has(entity) || !ID_RE.test(entity)) throw Object.assign(new Error('Okänd kamera'), { code: 404 });
  const width = Math.max(160, Math.min(1920, Math.round(w / 160) * 160));
  const key = entity + '@' + width;
  let c = camCache.get(key);
  if (!c || (Date.now() - c.at > CAM_TTL && !c.p)) {
    if (camBusy >= CAM_MAX && c && c.body) return sendImg(res, c);
    if (camBusy >= CAM_MAX) throw Object.assign(new Error('Upptaget, försök igen'), { code: 429 });
    const prev = c; c = { at: Date.now(), body: prev && prev.body, type: prev && prev.type };
    camBusy++;
    c.p = fetch(`${HA_URL}/api/camera_proxy/${entity}?width=${width}`, { headers: { Authorization: `Bearer ${HA_TOKEN}` }, signal: AbortSignal.timeout(10000) })
      .then(async r => { if (!r.ok) throw new Error('HA svarade ' + r.status); c.type = r.headers.get('content-type') || 'image/jpeg'; c.body = Buffer.from(await r.arrayBuffer()); c.at = Date.now(); })
      .finally(() => { camBusy--; c.p = null; });
    camCache.set(key, c);
  }
  if (c.p) { try { await c.p; } catch (e) { if (!c.body) { camCache.delete(key); throw Object.assign(new Error('Kunde inte hämta bilden'), { code: 404 }); } } }
  return sendImg(res, c);
}
// Livebild (MJPEG) från HA:s camera_proxy_stream, vidarebefordrad så att token stannar här.
// Strömmen stängs mot HA så fort webbläsaren släpper bilden. Högst STREAM_MAX samtidigt.
let streams = 0; const STREAM_MAX = Number(CAM_CFG.max_streams) || 12;
async function cameraStream(req, res, entity) {
  if (!CAMS.has(entity) || !ID_RE.test(entity) || entity === (VAC && VAC.map)) throw Object.assign(new Error('Okänd kamera'), { code: 404 });
  if (streams >= STREAM_MAX) throw Object.assign(new Error('För många liveströmmar'), { code: 429 });
  const ac = new AbortController(); streams++;
  let done = false; const end = () => { if (done) return; done = true; streams--; ac.abort(); };
  req.on('close', end); res.on('close', end);
  try {
    const r = await fetch(`${HA_URL}/api/camera_proxy_stream/${entity}`, { headers: { Authorization: `Bearer ${HA_TOKEN}` }, signal: ac.signal });
    const type = r.headers.get('content-type') || '';
    if (!r.ok || !r.body || !/^multipart\/x-mixed-replace/i.test(type)) { end(); throw Object.assign(new Error('Ingen liveström'), { code: 404 }); }
    res.writeHead(200, { ...SEC, 'Content-Type': type, 'Cache-Control': 'no-store', Connection: 'close' });
    const body = Readable.fromWeb(r.body);
    body.on('error', () => { end(); res.destroy(); });
    body.pipe(res);
  } catch (e) { end(); if (e.code) throw e; if (!res.headersSent) throw Object.assign(new Error('Ingen liveström'), { code: 404 }); res.destroy(); }
}
// Profilbilder för personerna i house.people (Patrik 2026-11-20). Hämtas från HA med token här,
// bara för entiteterna i config och bara sökvägar under /api/image/serve/.
const personCache = new Map();
async function personImage(res, entity) {
  if (!PEOPLE.has(entity)) throw Object.assign(new Error('Okänd person'), { code: 404 });
  const pic = PICS.get(entity);
  if (typeof pic !== 'string' || !/^\/api\/image\/serve\/[0-9a-f]{8,64}\/\d{2,4}x\d{2,4}$/.test(pic)) throw Object.assign(new Error('Ingen bild'), { code: 404 });
  let c = personCache.get(entity);
  if (!c || c.pic !== pic || Date.now() - c.at > 3600e3) {
    const r = await fetch(HA_URL + pic.replace(/\/\d+x\d+$/, '/256x256'), { headers: { Authorization: `Bearer ${HA_TOKEN}` }, signal: AbortSignal.timeout(8000) });
    const type = r.headers.get('content-type') || '';
    if (!r.ok || !/^image\//.test(type)) throw Object.assign(new Error('Kunde inte hämta bilden'), { code: 404 });
    c = { pic, at: Date.now(), type, body: Buffer.from(await r.arrayBuffer()) };
    personCache.set(entity, c);
  }
  res.writeHead(200, { ...SEC, 'Content-Type': c.type, 'Cache-Control': 'private, max-age=3600', 'Content-Length': c.body.length });
  res.end(c.body);
}
// Lagloggor från Team Tracker (ESPN). Bara loggorna i de konfigurerade sensorerna, bara https från espncdn.
const sportImgCache = new Map();
async function sportImage(res, entity, k) {
  const s = SPORT.get(entity), u = s && s.attributes && ['team', 'opponent', 'league'].includes(k) ? s.attributes[k + '_logo'] : null;
  if (typeof u !== 'string' || !/^https:\/\/a\.espncdn\.com\/[A-Za-z0-9_\/.%-]{1,300}\.png$/.test(u)) throw Object.assign(new Error('Ingen logga'), { code: 404 });
  let c = sportImgCache.get(u);
  if (!c) {
    const url = 'https://a.espncdn.com/combiner/i?img=' + encodeURIComponent(u.replace('https://a.espncdn.com', '')) + '&h=160&w=160'; // mindre bild, faller tillbaka på originalet
    let r = await fetch(url, { signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (!r || !r.ok || !/^image\//.test(r.headers.get('content-type') || '')) r = await fetch(u, { signal: AbortSignal.timeout(8000) });
    const type = r.headers.get('content-type') || '';
    if (!r.ok || !/^image\/(png|jpeg|webp|gif)/.test(type)) throw Object.assign(new Error('Kunde inte hämta loggan'), { code: 404 });
    const body = Buffer.from(await r.arrayBuffer()); if (body.length > 1500000) throw Object.assign(new Error('För stor'), { code: 404 });
    c = { type, body }; sportImgCache.set(u, c); if (sportImgCache.size > 60) sportImgCache.delete(sportImgCache.keys().next().value);
  }
  res.writeHead(200, { ...SEC, 'Content-Type': c.type, 'Cache-Control': 'private, max-age=86400', 'Content-Length': c.body.length });
  res.end(c.body);
}
// Omslag för spelarpopupen: HA:s media_player_proxy hämtas med token här, bara för spelarna i config
const mediaImgCache = new Map();
async function mediaImage(res, entity) {
  const pic = MEDIA_PIC_IDS.has(entity) ? PICS.get(entity) : null;
  if (typeof pic !== 'string' || !/^\/api\/(media_player_proxy|image_proxy|image\/serve)\/[^\s]{1,400}$/.test(pic)) throw Object.assign(new Error('Inget omslag'), { code: 404 });
  let c = mediaImgCache.get(entity);
  if (!c || c.pic !== pic) {
    const r = await fetch(HA_URL + pic, { headers: { Authorization: `Bearer ${HA_TOKEN}` }, signal: AbortSignal.timeout(8000) });
    const type = r.headers.get('content-type') || '';
    if (!r.ok || !/^image\//.test(type)) throw Object.assign(new Error('Kunde inte hämta omslaget'), { code: 404 });
    const body = Buffer.from(await r.arrayBuffer()); if (body.length > 3000000) throw Object.assign(new Error('För stort'), { code: 404 });
    c = { pic, type, body }; mediaImgCache.set(entity, c);
  }
  res.writeHead(200, { ...SEC, 'Content-Type': c.type, 'Cache-Control': 'no-store', 'Content-Length': c.body.length });
  res.end(c.body);
}
function sendImg(res, c) {
  if (!/^image\//.test(c.type || '')) throw Object.assign(new Error('Ingen bild'), { code: 404 });
  res.writeHead(200, { ...SEC, 'Content-Type': c.type, 'Cache-Control': 'no-store', 'Content-Length': c.body.length });
  res.end(c.body);
}

const APP_VERSION = (() => { try { return (readFileSync(join(ROOT, 'public', 'house.js'), 'utf8').match(/VERSION = '([0-9.]+)'/) || [])[1] || '?'; } catch { return '?'; } })();
const server = http.createServer(async (req, res) => {
  // /healthz svarar utan inloggning (bara anslutningsstatus och version, inget om huset), så att
  // installationen kan kontrollera att rätt version körs efter ombyggnad (0.56)
  if (req.url === '/healthz') return json(res, connected ? 200 : 503, { connected, version: APP_VERSION });
  if (!authOk(req)) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Observatory"' }); return res.end('Inloggning krävs'); }
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/settings' && req.method === 'PUT') {
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON krävs' });
      const origin = req.headers.origin;
      let sameOrigin = true; if (origin) { try { sameOrigin = new URL(origin).host === req.headers.host; } catch { sameOrigin = false; } }
      if (!sameOrigin) return json(res, 403, { error: 'Fel ursprung' });
      const next = { ...(await readSettings()), ...cleanSettings(JSON.parse(await readBody(req, 4096))) };
      await mkdir(DATA_DIR, { recursive: true });
      const tmp = SETTINGS_FILE + '.tmp';
      await writeFile(tmp, JSON.stringify({ ...next, saved: new Date().toISOString() }, null, 1));
      await rename(tmp, SETTINGS_FILE);
      return json(res, 200, next);
    }
    if (url.pathname === '/api/settings') return json(res, 200, await readSettings());
    if (url.pathname === '/api/plan' && req.method === 'PUT') {
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON krävs' });
      const origin = req.headers.origin;
      let sameOrigin = true; if (origin) { try { sameOrigin = new URL(origin).host === req.headers.host; } catch { sameOrigin = false; } }
      if (!sameOrigin) return json(res, 403, { error: 'Fel ursprung' });
      const plan = JSON.parse(await readBody(req, 32 * 1024));
      if (!validPlan(plan)) return json(res, 400, { error: 'Ogiltig planritning' });
      await mkdir(DATA_DIR, { recursive: true });
      const tmp = PLAN_FILE + '.tmp';
      await writeFile(tmp, JSON.stringify({ markers: plan.markers, v: plan.v || 1, saved: new Date().toISOString() }, null, 1));
      await rename(tmp, PLAN_FILE);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/plan') {
      try { return json(res, 200, JSON.parse(await readFile(PLAN_FILE, 'utf8'))); }
      catch { return json(res, 200, {}); }
    }
    if (url.pathname === '/api/layout' && req.method === 'PUT') {
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON krävs' });
      const layout = JSON.parse(await readBody(req));
      if (!validLayout(layout)) return json(res, 400, { error: 'Ogiltig layout' });
      await mkdir(DATA_DIR, { recursive: true });
      const tmp = LAYOUT_FILE + '.tmp';
      await writeFile(tmp, JSON.stringify({ boxes: layout.boxes || {}, hotspots: layout.hotspots || {}, locks: layout.locks || {}, temps: layout.temps || {}, ...(layout.title ? { title: layout.title } : {}), ...(layout.views ? { views: layout.views } : {}), saved: new Date().toISOString() }, null, 1));
      await rename(tmp, LAYOUT_FILE);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/themes' && req.method === 'POST') {
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON krävs' });
      const origin = req.headers.origin;
      let sameOrigin = true; if (origin) { try { sameOrigin = new URL(origin).host === req.headers.host; } catch { sameOrigin = false; } }
      if (!sameOrigin) return json(res, 403, { error: 'Fel ursprung' });
      return json(res, 200, await themePost(JSON.parse(await readBody(req, 8192))));
    }
    if (url.pathname === '/api/control' && req.method === 'POST') {
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return json(res, 415, { error: 'JSON krävs' });
      const origin = req.headers.origin;
      let sameOrigin = true; if (origin) { try { sameOrigin = new URL(origin).host === req.headers.host; } catch { sameOrigin = false; } }
      if (!sameOrigin) return json(res, 403, { error: 'Fel ursprung' });
      return json(res, 200, await control(JSON.parse(await readBody(req, 4096))));
    }
    if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
    if (url.pathname === '/api/layout') {
      try { return json(res, 200, JSON.parse(await readFile(LAYOUT_FILE, 'utf8'))); }
      catch { return json(res, 200, {}); }
    }
    if (url.pathname === '/api/house') return json(res, 200, SPORT_CFG ? { ...(CONFIG.house || {}), sports: SPORT_CFG } : (CONFIG.house || {}));
    if (url.pathname === '/api/water') return json(res, 200, CONFIG.water || {});
    if (url.pathname === '/api/heatpump') return json(res, 200, CONFIG.heatpump || {});
    if (url.pathname === '/api/solar') return json(res, 200, CONFIG.solar || {});
    if (url.pathname === '/api/ftx') return json(res, 200, CONFIG.ftx || {});
    if (url.pathname === '/api/charger') return json(res, 200, CONFIG.charger || {});
    if (url.pathname === '/api/battery') return json(res, 200, CONFIG.battery || {});
    if (url.pathname === '/api/timeline') return json(res, 200, CONFIG.timeline || {});
    if (url.pathname === '/api/timeline/stats') return json(res, 200, await timelineStats(url.searchParams));
    if (url.pathname === '/api/charging-year') return json(res, 200, await chargingYear(Number(url.searchParams.get('year')) || 0));
    if (url.pathname === '/api/car') return json(res, 200, CONFIG.car || {});
    if (url.pathname === '/api/temps') return json(res, 200, CONFIG.temps || {});
    if (url.pathname === '/api/spa') return json(res, 200, CONFIG.spa || {});
    if (url.pathname === '/api/radiators') return json(res, 200, CONFIG.radiators || {});
    if (url.pathname === '/api/themes') return json(res, 200, await listThemes());
    if (url.pathname === '/api/calendar') return json(res, 200, await calendar());
    if (url.pathname === '/api/calendar/month') return json(res, 200, withSportsRange(await calendarMonth(url.searchParams.get('y'), url.searchParams.get('m'))));
    if (url.pathname === '/api/weather') return json(res, 200, await weatherForecast());
    if (url.pathname === '/api/monthly') return json(res, 200, await monthly(url.searchParams.get('entity') || '', Number(url.searchParams.get('months')), url.searchParams.get('stat') || 'change'));
    if (url.pathname === '/api/daily') return json(res, 200, await daily(url.searchParams.get('entity') || '', Number(url.searchParams.get('days')), url.searchParams.get('stat') || 'change'));
    if (url.pathname === '/api/history') return json(res, 200, await history(url.searchParams.get('entity') || '', Number(url.searchParams.get('hours')), url.searchParams.get('attr') || ''));
    if (url.pathname === '/api/config') return json(res, 200, CONFIG.card);
    if (url.pathname === '/api/states') return json(res, 200, snapshot());
    // Felsökning av seghet: bara antal och tider, inga värden
    if (url.pathname === '/api/diag') return json(res, 200, { streams: clients.size, ha_pending: pending.size, shared_inflight: inflight.size,
      hist_cache: histCache.size, uptime_s: Math.round(process.uptime()), rss_mb: Math.round(process.memoryUsage().rss / 1e6), ha_slow: haSlow.slice(-10) });
    if (url.pathname === '/api/money') return json(res, 200, await money());
    if (url.pathname === '/api/devices_today') return json(res, 200, await devicesToday());
    if (url.pathname === '/api/music/library') return json(res, 200, await maLibrary(url.searchParams.get('type') || ''));
    if (url.pathname === '/api/music/img') return await maImage(res, url.searchParams.get('id'));
    if (url.pathname === '/api/music/search') return json(res, 200, await maSearch(url.searchParams.get('q')));
    if (url.pathname === '/api/stats') return json(res, 200, await stats(Number(url.searchParams.get('hours'))));
    if (url.pathname === '/api/stream') {
      res.writeHead(200, { ...SEC, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`event: snapshot\ndata: ${JSON.stringify(snapshot())}\n\n`);
      clients.add(res);
      // Högst 40 strömmar: de äldsta stängs först (en skärm som fortfarande lever kopplar upp sig igen)
      while (clients.size > 40) dropClient(clients.values().next().value);
      const ping = setInterval(() => { if (res.destroyed) return dropClient(res); res.write(': ping\n\n'); }, 25000);
      const done = () => { clearInterval(ping); clients.delete(res); };
      req.on('close', done); res.on('close', done); res.on('error', done);
      return;
    }
    if (url.pathname === '/api/camera_stream') return await cameraStream(req, res, url.searchParams.get('entity') || '');
    if (url.pathname === '/api/sport_img') return await sportImage(res, url.searchParams.get('e') || '', url.searchParams.get('k') || '');
    if (url.pathname === '/api/media_img') return await mediaImage(res, url.searchParams.get('e') || '');
    if (url.pathname === '/api/person_img') return await personImage(res, url.searchParams.get('entity') || '');
    if (url.pathname === '/api/camera') return await cameraImage(res, url.searchParams.get('entity') || '', Number(url.searchParams.get('w')) || 640);
    // Statiska filer från public/
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = normalize(join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + '/') || !MIME[extname(file)]) { res.writeHead(404); return res.end('Hittades inte'); }
    const body = await readFile(file);
    res.writeHead(200, { ...SEC, 'Content-Type': MIME[extname(file)], 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch (e) {
    if (e.code === 'ENOENT') { res.writeHead(404); return res.end('Hittades inte'); }
    if ([400, 403, 404, 413, 429].includes(e.code)) return json(res, e.code, { error: e.message });
    if (e instanceof SyntaxError) return json(res, 400, { error: 'Ogiltig JSON' });
    json(res, 502, { error: e.message });
  }
});

server.listen(PORT, BIND, () => console.log(`Observatory på http://${BIND}:${PORT}  (HA: ${HA_URL}, ${ALLOWED.size} entiteter)`));
connect();
