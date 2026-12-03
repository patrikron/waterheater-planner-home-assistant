// Felsökning av scrollhopp på mobilen (0.64.1): öppna index.html?dbg. Visar scrollY, sidans höjd och vad som hände strax före ett hopp.
(() => {
  if (!/[?&]dbg(=|&|$)/.test(location.search)) return;
  const log = [], t0 = performance.now(), T = () => ((performance.now() - t0) / 1000).toFixed(1);
  const add = s => { log.push(T() + ' ' + s); if (log.length > 40) log.shift(); };
  const box = document.createElement('pre');
  box.style.cssText = 'position:fixed;left:4px;right:4px;bottom:4px;z-index:9999;max-height:42vh;overflow:auto;margin:0;padding:6px 8px;font:10px/1.35 ui-monospace,monospace;background:rgba(0,0,0,.85);color:#9f9;border:1px solid #4a4;border-radius:4px;white-space:pre-wrap;pointer-events:auto';
  const st = () => (new Error().stack || '').split('\n').slice(2, 4).map(x => x.trim().replace(/^at /, '').replace(location.origin + '/', '')).join(' < ');
  // Programmatisk scroll och fokus
  for (const [o, n] of [[window, 'scrollTo'], [window, 'scrollBy'], [window, 'scroll'], [Element.prototype, 'scrollIntoView'], [Element.prototype, 'scrollTo'], [HTMLElement.prototype, 'focus']]) {
    const f = o[n]; if (!f) continue;
    o[n] = function (...a) { add(`${n} ${this === window ? 'window' : (this.id || this.className || this.tagName)} ${st()}`); return f.apply(this, a); };
  }
  let touching = false, lastY = scrollY, lastH = 0, frames = 0, jumps = 0;
  addEventListener('touchstart', () => { touching = true; add('touchstart'); }, { passive: true, capture: true });
  addEventListener('touchend', () => { touching = false; add('touchend y=' + Math.round(scrollY)); }, { passive: true, capture: true });
  addEventListener('resize', () => add(`resize ${innerWidth}x${innerHeight}`));
  if (window.visualViewport) visualViewport.addEventListener('resize', () => add('vv-resize ' + Math.round(visualViewport.height)));
  addEventListener('obs-render', () => { frames++; });
  addEventListener('focusin', e => add('focusin ' + (e.target.id || e.target.className || e.target.tagName)));
  addEventListener('hashchange', () => add('hashchange ' + location.hash));
  addEventListener('pageshow', e => add('pageshow persisted=' + e.persisted));
  // Stora DOM-ändringar (fler än 3 element bort på en gång)
  new MutationObserver(ms => { for (const m of ms) if (m.target !== box && [...m.removedNodes].filter(n => n.nodeType === 1).length > 3) add(`dom ${m.target.id || m.target.className || m.target.tagName} -${m.removedNodes.length} +${m.addedNodes.length}`); })
    .observe(document.documentElement, { childList: true, subtree: true });
  function tick() {
    const y = Math.round(scrollY), h = document.documentElement.scrollHeight;
    if (h < lastH - 100) add(`höjd ${lastH} -> ${h}`);
    if (lastY > 300 && y < 60) { jumps++; add(`HOPP ${lastY} -> ${y} ${touching ? '(finger på skärmen)' : ''} höjd ${h}`); }
    lastY = y; lastH = h;
    const txt = `y=${y} höjd=${h} vy=${innerHeight} renders=${frames} hopp=${jumps}\n` + log.slice(-14).join('\n'); if (txt !== box.textContent) box.textContent = txt;
    requestAnimationFrame(tick);
  }
  addEventListener('DOMContentLoaded', () => { document.body.appendChild(box); tick(); });
  if (document.body) { document.body.appendChild(box); tick(); }
})();
