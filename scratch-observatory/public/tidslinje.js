// Tidslinjen: samma kort som i Home Assistant (load-timeline-card.js), matat från den egna servern.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  let states = {}, connected = false, C = {};
  const card = $('tl');
  const getJSON = async u => { const r = await fetch(u, { cache: 'no-store' }); const j = await r.json(); if (!r.ok) throw new Error(j.error || r.statusText); return j; };
  const callWS = m => getJSON('api/timeline/stats?' + new URLSearchParams({ start: Date.parse(m.start_time), end: Date.parse(m.end_time), period: m.period, ids: m.statistic_ids.join(',') }));
  let queued = false;
  const push = () => {
    if (queued) return; queued = true;
    requestAnimationFrame(() => {
      queued = false;
      $('badge').className = 'badge ' + (connected ? 'live' : 'stale');
      $('badge').lastElementChild.textContent = connected ? 'Live · Home Assistant' : 'Väntar på data';
      if (connected) card.hass = { states, callWS };
    });
  };
  card.addEventListener('hass-more-info', e => {
    e.stopPropagation();
    const l = (C.lanes || []).find(x => (x.live || x.stat) === e.detail.entityId);
    if (l && l.page) location.href = l.page;
  });
  const tick = () => { const d = new Date(); $('clock').textContent = d.toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long' }) + ' · ' + d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' }); };
  setInterval(tick, 20000); tick();
  (async () => {
    C = await getJSON('api/timeline');
    if (C.title) $('title').textContent = C.title;
    if (C.subtitle) $('subtitle').textContent = C.subtitle;
    card.setConfig({ plain: true, lanes: C.lanes });
    const es = new EventSource('api/stream');
    es.addEventListener('snapshot', e => { const d = JSON.parse(e.data); states = d.states; connected = d.connected; push(); });
    es.addEventListener('state', e => { const s = JSON.parse(e.data); states[s.entity_id] = s; push(); });
    es.onerror = () => { connected = false; push(); };
  })().catch(e => { $('subtitle').textContent = 'Kunde inte starta: ' + e.message; });
})();
