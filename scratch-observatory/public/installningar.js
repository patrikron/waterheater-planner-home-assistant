// Inställningssidan: funktioner som går att slå av och på, och gränser för färgerna i översiktens rutor.
// Sparas på servern (data/settings.json) och gäller alla skärmar; översikten och kiosken läser om dem varje minut.
(() => {
  'use strict';
  const VERSION = '0.36.0';
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const nf = v => (+v).toLocaleString('sv-SE', { maximumFractionDigits: 1 });
  let S = null, saved = null;

  const TOGGLES = [
    ['box_pills', 'Rutor som kapslar', 'Rutorna på husbilden blir små runda kapslar med ikon och värde. Första trycket fäller ut kapseln med allt innehåll, nästa öppnar panelen. Av = den vanliga designen.'],
    ['value_colors', 'Färgade värden', 'Solpaneler blir gul när de producerar. Huset och Import/Export färgas efter hur stor effekten är.'],
    ['effects', 'Effekter', 'Rutor och paneler tonar fram ur oskärpa, glasad panel och grafer som ritas fram. Alltid av i kioskens lite-läge.'],
    ['menu_icons', 'Menyn utan text', 'Menyn längst ned visar bara ikoner, med antal igång som bricka. Gäller kiosken och översiktens meny.'],
    ['kiosk_people', 'Hemma/borta i kiosken', 'Bild och namn längst ned i kioskens kalenderkolumn som visar vem som är hemma och sedan när.'],
    ['weather_fx', 'Vädret på bilden', 'Regn, snö, moln, dimma, åska och sol ritas över husbilden efter vädret i Home Assistant. Stillbild om systemet ber om mindre rörelse.'],
    ['solar_shimmer', 'Skimmer på solpanelerna', 'Ett svagt sken och en ljusstrimma över taket på bilden när panelerna producerar.'],
  ];
  // Val med flera lägen: [nyckel, rubrik, [[värde, knapptext, beskrivning], ...]]
  const PICKS = [
    ['box_layout', 'Layout', [
      ['standard', 'Vanlig', 'Alla rutor ligger på husbilden där du har placerat dem.'],
      ['band', 'Energiraden överst', 'Solpaneler, Batteri, Huset och Elnät visas som stora rutor i en rad ovanför husbilden, med pilar för vart elen går. Övriga rutor blir kapslar på bilden. I kiosken ligger de fyra stora rutorna på bilden i stället.'],
      ['four', 'Fyra stora runt huset', 'Solpaneler, Batteri, Huset och Elnät blir stora rutor på bilden med streck till huset. Övriga rutor blir kapslar med streck.']]],
  ];
  const LIMITS = [
    { title: 'Huset (förbrukning)', keys: ['house_low_kw', 'house_high_kw', 'house_max_kw'],
      scale: s => [['c-low', `under ${nf(s.house_low_kw)} kW`, 'Låg'], ['', `${nf(s.house_low_kw)}–${nf(s.house_high_kw)} kW`, 'Normal'], ['c-warn', `${nf(s.house_high_kw)}–${nf(s.house_max_kw)} kW`, 'Hög'], ['c-high', `över ${nf(s.house_max_kw)} kW`, 'Mycket hög']],
      labels: ['Låg under', 'Hög från', 'Mycket hög från'] },
    { title: 'Import / Export', keys: ['import_high_kw', 'import_max_kw'],
      scale: s => [['c-low', 'export (säljer)', 'Export'], ['', `import under ${nf(s.import_high_kw)} kW`, 'Normal'], ['c-warn', `${nf(s.import_high_kw)}–${nf(s.import_max_kw)} kW`, 'Hög'], ['c-high', `över ${nf(s.import_max_kw)} kW`, 'Mycket hög']],
      labels: ['Hög import från', 'Mycket hög från'] },
  ];

  function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => t.hidden = true, 3200); }
  const dirty = () => JSON.stringify(S) !== JSON.stringify(saved);
  // Gränserna måste stiga, annars blir färgskalan fel
  function problem() {
    for (const g of LIMITS) for (let i = 1; i < g.keys.length; i++) if (!(S[g.keys[i]] > S[g.keys[i - 1]])) return `${g.title}: ${g.labels[i].toLowerCase()} måste vara större än ${g.labels[i - 1].toLowerCase()}.`;
    return '';
  }
  function render() {
    const err = problem();
    $('set').innerHTML = `<div class="wh"><div><div class="eyebrow">Översikten och kiosken</div><h3>Visning</h3></div>
        <div class="btns"><button data-act="reset" ${dirty() ? '' : 'disabled'}>Ångra</button><button class="primary" data-act="save" ${dirty() && !err ? '' : 'disabled'}>Spara</button></div></div>
      <div class="srows">${PICKS.map(([k, l, opts]) => { const cur = opts.find(o => o[0] === S[k]) || opts[0]; return `<div class="srow spick"><div><b>${esc(l)}</b><small>${esc(cur[2])} Gäller översikten och kiosken. Varje layout sparar egna platser när du redigerar.</small></div>
        <div class="pseg" role="group">${opts.map(([v, t]) => `<button type="button" data-pick="${k}" data-val="${v}" aria-pressed="${cur[0] === v}">${esc(t)}</button>`).join('')}</div></div>`; }).join('')}${TOGGLES.map(([k, l, d]) => `<div class="srow"><div><b>${esc(l)}</b><small>${esc(d)}</small></div>
        <button class="tgl ${S[k] ? 'on' : ''}" data-tgl="${k}" aria-pressed="${!!S[k]}"><i></i>${S[k] ? 'På' : 'Av'}</button></div>`).join('')}</div>
      <div class="eyebrow sgap">Gränser för färgerna</div>
      <div class="lgrid${S.value_colors ? '' : ' off'}">${LIMITS.map(g => `<div class="lcard"><h4>${esc(g.title)}</h4>
        <div class="lfl">${g.keys.map((k, i) => `<label class="fld"><span>${esc(g.labels[i])}</span><span class="nin"><input type="number" inputmode="decimal" min="0" max="50" step="0.1" data-num="${k}" value="${S[k]}"><em>kW</em></span></label>`).join('')}</div>
        <div class="lscale">${g.scale(S).map(([c, t, n]) => `<div class="ls"><b class="v ${c}">${esc(n)}</b><small>${esc(t)}</small></div>`).join('')}</div></div>`).join('')}</div>
      ${mediaHtml()}
      ${err ? `<div class="serr">${esc(err)}</div>` : ''}
      <p class="snote">Sparade inställningar gäller alla skärmar. Översikten och kiosken hämtar dem inom en minut.</p>`;
  }
  // Mediaenheter: vilka som visas i mediapanelen och kiosken (dolda sparas i media_hidden)
  let MED = null;
  function mediaHtml() {
    if (!MED) return '';
    const hid = new Set(S.media_hidden || []);
    const chip = p => { const on = !hid.has(p.entity); return `<button class="mtg${on ? ' on' : ''}" data-mhide="${esc(p.entity)}" aria-pressed="${on}">${on ? '✓ ' : ''}${esc(p.name)}</button>`; };
    const grp = (t, d, list) => list && list.length ? `<div class="mgrp"><h4>${esc(t)}</h4><small>${esc(d)}</small><div class="mtgs">${list.map(chip).join('')}</div></div>` : '';
    const A = MED.ma || {};
    return `<div class="eyebrow sgap">Mediaenheter</div><div class="mset">
      ${grp('Enheter i listan', 'Visas under Alla enheter i mediapanelen och i kioskens rad längst upp när de spelar.', MED.players)}
      ${grp('Grupper att spela på', 'Grupperna i Music Assistant som går att välja under Spela på.', A.groups || MED.groups)}
      ${grp('Högtalare att spela på', 'Högtalarna i Music Assistant som går att välja under Spela på.', A.players)}</div>`;
  }
  async function load() {
    try { const h = await fetch('api/house', { cache: 'no-store' }).then(r => r.json()); MED = h.media || null; } catch {}
    const r = await fetch('api/settings', { cache: 'no-store' }); if (!r.ok) throw new Error(r.statusText);
    saved = await r.json(); delete saved.saved; S = { ...saved }; render();
  }
  async function save() {
    const r = await fetch('api/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(S) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return toast('Kunde inte spara: ' + (j.error || r.statusText));
    saved = { ...j }; S = { ...j }; render(); toast('Inställningarna är sparade.');
  }
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-tgl]'), a = e.target.closest('[data-act]');
    const mh = e.target.closest('[data-mhide]');
    if (mh) { const x = mh.dataset.mhide, l = S.media_hidden || []; S.media_hidden = l.includes(x) ? l.filter(y => y !== x) : [...l, x]; render(); }
    if (t) { S[t.dataset.tgl] = !S[t.dataset.tgl]; render(); }
    const pk = e.target.closest('[data-pick]'); if (pk) { S[pk.dataset.pick] = pk.dataset.val; render(); }
    if (a && a.dataset.act === 'save') save();
    if (a && a.dataset.act === 'reset') { S = { ...saved }; render(); }
  });
  document.addEventListener('change', e => {
    const k = e.target.dataset && e.target.dataset.num; if (!k) return;
    const v = parseFloat(String(e.target.value).replace(',', '.'));
    if (Number.isFinite(v) && v >= 0 && v <= 50) S[k] = Math.round(v * 10) / 10;
    render();
  });
  window.addEventListener('beforeunload', e => { if (S && dirty()) e.preventDefault(); });
  function tick() {
    const d = new Date();
    $('clock').textContent = d.toLocaleDateString('sv-SE', { weekday: 'long', day: 'numeric', month: 'long' }) + ' · ' + d.toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
  }
  setInterval(tick, 20000); tick();
  load().catch(e => { $('set').innerHTML = `<div class="empty">Kunde inte hämta inställningarna (${esc(e.message)}).</div>`; });
  console.info('observatory settings view', VERSION);
})();
