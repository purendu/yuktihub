const TFS = ['1m', '5m', '15m', '1h'], SEC = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600 }, $ = id => document.getElementById(id), f = SMC.fmt;
const state = { tf: '1m', data: {}, an: {}, closed: {}, panel: 'zones', sig: null, off: 0, lastKey: null };
const chart = LightweightCharts.createChart($('chart'), {
  layout: { background: { color: '#0d1117' }, textColor: '#c9d1d9' }, autoSize: true,
  grid: { vertLines: { color: '#161b22' }, horzLines: { color: '#161b22' } },
  timeScale: { timeVisible: true, secondsVisible: false }, rightPriceScale: { borderColor: '#30363d' } });
const series = chart.addCandlestickSeries({ upColor: '#26a69a', downColor: '#ef5350', wickUpColor: '#26a69a', wickDownColor: '#ef5350', borderVisible: false });
let lines = [];
const dirName = d => (d > 0 ? 'Bullish' : d < 0 ? 'Bearish' : 'Neutral');
const cls = d => (d > 0 ? 'bull' : d < 0 ? 'bear' : 'neu');
const tstr = (t, sec) => new Date(t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', ...(sec ? { second: '2-digit' } : {}) });

async function api(url, body) {
  const opt = body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'smc' }, body: JSON.stringify(body) };
  const r = await fetch(url, opt);
  if (r.status === 401) { location.replace('/login'); throw new Error('Session expired'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status); return j;
}
const get = url => api(url);
async function refresh() {
  const live = $('live');
  try {
    const res = await Promise.all(TFS.map(tf => get('/api/candles?tf=' + tf)));
    state.off = res[0].now - Date.now() / 1000; // server clock offset
    const now = nowSec();
    res.forEach((r, i) => { const tf = TFS[i];
      state.data[tf] = r.candles;
      state.closed[tf] = SMC.closed(r.candles, SEC[tf], now);   // analysis uses CLOSED candles only
      state.an[tf] = SMC.analyze(state.closed[tf], tf === '1m' ? 2 : 3); });
    state.sig = SMC.scalp(state.an['1h'], state.an['15m'], state.an['5m'], state.an['1m'], state.closed['1m']);
    await updateHistory();
    render();
    live.className = 'live ok'; live.querySelector('span').textContent = 'live ' + new Date().toLocaleTimeString();
  } catch (e) {
    live.className = 'live err'; live.querySelector('span').textContent = 'data error: ' + e.message;
  }
}

// ---- signal history lives on the server (one entry per setup key; alerts are sent server-side)
async function updateHistory() {
  const j = await get('/api/signals'), top = j.history[0];
  if (state.hist && top && top.key !== state.lastKey && !state.hist.some(x => x.key === top.key)) { state.fresh = top.key; alertNew(top); }
  if (top) state.lastKey = top.key;
  state.hist = j.history;
}
const nowSec = () => Date.now() / 1000 + state.off;
function alertNew(s) {
  document.title = `${s.dir} @ ${f(s.entry)} | BTC SMC`;
  if (navigator.vibrate) navigator.vibrate(200);
  if ($('sound') && $('sound').checked) try { const c = new AudioContext(), o = c.createOscillator(); o.frequency.value = s.dir === 'LONG' ? 880 : 440; o.connect(c.destination); o.start(); o.stop(c.currentTime + 0.25); } catch {}
}
setInterval(() => { const sec = SEC[state.tf], left = Math.max(0, Math.ceil(sec - (nowSec() % sec))); const e = $('countdown');
  if (e) e.textContent = state.tf + ' close in ' + (left >= 60 ? Math.floor(left / 60) + 'm ' + (left % 60) + 's' : left + 's'); }, 500);

function render() {
  const d = state.data[state.tf], a = state.an[state.tf];
  series.setData(d); series.setMarkers([]);
  $('price').textContent = '$' + state.data['1m'].at(-1).close.toLocaleString();
  renderSignal(); renderMtf(); renderIct(); drawZones(); renderTable();
}
const rrText = t => (t.rrs || [1, 2, 3]).map(x => '1:' + x).join(' / ');
function renderSignal() {
  const s = state.sig, t = activeTrade(), h1 = state.an['1h'].trend;
  const dir = t ? t.dir : s.dir, isNew = t && state.fresh === t.key;
  let h = `<div class="dirline">Market direction (1h): <b class="${cls(h1)}">${dirName(h1)}</b> <small>15m ${dirName(state.an['15m'].trend)} · 5m ${dirName(state.an['5m'].trend)}</small></div>`;
  h += `<div class="sig ${dir}">${dir}${t ? ' <small>' + (t.closed ? t.status : 'confirmed ' + tstr(t.time, true)) + '</small>' : ''}</div>`;
  if (t) {
    h += `<div class="grid"><span>Entry</span><b>${f(t.entry)}</b><span>Stop loss</span><b class="bear">${f(t.sl)}</b>` +
      t.tps.map((p, i) => `<span>TP${i + 1}</span><b class="bull">${f(p)}</b>`).join('') + `<span>Risk : reward</span><b>${rrText(t)}</b></div>`;
    h += '<ul><li>Closed-candle confirmation: ' + (t.setup || '') + '</li>' + (s.dir === 'WAIT' ? '<li>Next setup: ' + s.reasons[0] + '</li>' : '') + '</ul>';
  } else h += '<ul>' + s.reasons.map(r => `<li>${r}</li>`).join('') + '</ul>';
  const checks = t && t.checks ? t.checks : s.checks;
  h += '<div class="checks">' + checks.map(c => `<span class="chip ${c.ok ? 'ok' : 'no'}" title="${c.detail}">${c.ok ? '✓' : '✗'} ${c.name}</span>`).join('') + '</div>';
  $('signal').className = 'card' + (isNew ? ' flash' : ''); $('signal').innerHTML = h;
  renderTrade(t);
}
function renderTrade(t) {
  const el = $('trade');
  if (!t) { el.innerHTML = '<h3>Trade setup</h3><div class="muted">No active confirmed setup. Levels appear only after a strict closed-candle confirmation.</div>'; return; }
  const long = t.dir === 'LONG', risk = Math.abs(t.entry - t.sl), pct = x => (Math.abs(x - t.entry) / t.entry * 100).toFixed(2) + '%';
  el.innerHTML = `<h3>Trade setup <span class="${t.dir}">${t.dir}</span></h3><table class="lv">
   <tr class="${long ? 'bull' : 'bear'}"><td>${t.dir} ENTRY</td><td>${f(t.entry)}</td><td></td></tr>
   <tr class="bear"><td>STOP LOSS</td><td>${f(t.sl)}</td><td>-${pct(t.sl)}</td></tr>` +
    t.tps.map((p, i) => `<tr class="bull"><td>TP${i + 1}</td><td>${f(p)}</td><td>${(t.rrs || [1, 2, 3])[i]}R · +${pct(p)}</td></tr>`).join('') +
    `</table><div class="muted">R:R ${rrText(t)} · risk ${f(risk)} pts<br>Status: <b>${t.status || 'OPEN'}</b> · ${tstr(t.time, true)}${t.zone ? '<br>Zone: ' + t.zone.kind + ' ' + f(t.zone.lo) + ' – ' + f(t.zone.hi) : ''}</div>`;
}
function renderMtf() {
  $('mtf').innerHTML = ['1h', '15m', '5m', '1m'].map(tf => { const t = state.an[tf].trend;
    return `<div><b>${tf}</b><span class="${cls(t)}">${dirName(t)}</span></div>`; }).join('');
}
function renderIct() {
  const tf = state.tf;
  const a = state.an[tf], i = a.ict; $('ictTf').textContent = tf + ' range';
  if (!i) return $('ict').textContent = 'Not enough data';
  $('ict').innerHTML = `<div class="grid"><span>Zone</span><b class="${i.zone === 'premium' ? 'bear' : 'bull'}">${i.zone}</b>
  <span>Range</span><b>${f(i.low)} – ${f(i.high)}</b><span>Equilibrium</span><b>${f(i.eq)}</b>
  <span>OTE (62–79%)</span><b>${f(i.ote.lo)} – ${f(i.ote.hi)}</b><span>In OTE</span><b>${i.inOte ? 'yes' : 'no'}</b></div>`;
}
// ---------- chart view settings (mode + independent toggles), remembered per browser
const VK = 'smc_view_v1', VDEF = { mode: 'full', fvg: true, ob: true, liq: true, bos: true, ote: true, sweep: true, disp: true };
const view = (() => { try { return { ...VDEF, ...JSON.parse(localStorage.getItem(VK)) }; } catch { return { ...VDEF }; } })();
const COL = { fvg: '#388bfd', ob: '#ff9800', bb: '#a855f7', eq: '#8957e5', ote: '#d2b4fe', bull: '#3fb950', bear: '#f85149', sweep: '#f2cc0c' };
// CLEAN shows only FVG, OB and the trade; FULL honours every toggle.
const on = k => (view.mode === 'full' ? view[k] : (k === 'fvg' || k === 'ob') && view[k]);
const overlap = (a, b) => Math.max(0, Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo)) / Math.max(1e-9, Math.min(a.hi - a.lo, b.hi - b.lo));
function nearestActive(arr, px, n) {
  const out = [];
  arr.filter(z => z.active).sort((x, y) => Math.abs((x.lo + x.hi) / 2 - px) - Math.abs((y.lo + y.hi) / 2 - px)).forEach(z => {
    if (out.length < n && !out.some(o => o.dir === z.dir && overlap(o, z) > 0.5)) out.push(z); });
  return out;
}
function buildScene() {
  const a = state.an[state.tf], n = state.closed[state.tf].length, px = a.px, full = view.mode === 'full';
  const sc = { zones: [], lines: [], links: [], sweeps: [], disp: [] }, name = d => (d > 0 ? 'BULLISH' : 'BEARISH');
  if (on('fvg')) nearestActive(a.fvgs, px, full ? 4 : 3).forEach(z => sc.zones.push({ kind: 'FVG', lo: z.lo, hi: z.hi, fromTime: z.time, color: COL.fvg, label: name(z.dir) + ' FVG' }));
  if (on('ob')) nearestActive(a.obs, px, full ? 4 : 3).forEach(z => sc.zones.push({ kind: 'OB', lo: z.lo, hi: z.hi, fromTime: z.time, color: COL.ob, label: name(z.dir) + ' OB' }));
  if (on('ob') && full) nearestActive(a.breakers, px, 2).forEach(z => sc.zones.push({ kind: 'BB', lo: z.lo, hi: z.hi, fromTime: z.fromTime, color: COL.bb, dash: true, label: name(z.dir) + ' BB' }));
  if (on('ote') && a.ict) {
    sc.zones.push({ kind: 'OTE', lo: a.ict.ote.lo, hi: a.ict.ote.hi, fromTime: a.ict.fromTime, color: COL.ote, alpha: 0.13, label: 'OTE 62-79%' });
    sc.lines.push({ kind: 'EQ', price: a.ict.eq, fromTime: a.ict.fromTime, color: '#8b949e', dash: [2, 4], alpha: 0.7, label: 'EQ 50%' });
  }
  if (on('liq')) nearestActive(a.eqs.map(z => ({ ...z, hi: z.lo })), px, 4).forEach(z => sc.lines.push({ kind: z.type, price: z.lo, fromTime: z.fromTime, color: COL.eq, label: z.type }));
  if (on('bos')) a.events.filter(e => e.idx >= n - 150).slice(-6).forEach(e => sc.links.push({ kind: e.kind, dir: e.dir, price: e.level, fromTime: e.fromTime, toTime: e.time, color: e.dir > 0 ? COL.bull : COL.bear }));
  if (on('sweep')) a.sweeps.filter(x => x.idx >= n - 150).slice(-4).forEach(x => sc.sweeps.push({ dir: x.dir, price: x.lo, time: x.time, fromTime: x.fromTime }));
  if (on('disp')) a.disp.filter(x => x.idx >= n - 80).slice(-5).forEach(x => sc.disp.push({ dir: x.dir, time: x.time }));
  return sc;
}
// Active confirmed trade: the live signal, or the latest server-recorded signal that is still open (max 30 min old).
function activeTrade() {
  const s = state.sig, rec = key => (state.hist || []).find(h => h.key === key);
  if (s.dir !== 'WAIT') { const h = rec(s.key); return h ? h : { ...s, status: 'OPEN', closed: false }; }
  const h = (state.hist || [])[0];
  return h && !h.closed && nowSec() - h.time < 1800 ? h : null;
}
function drawZones() {
  Overlay.setScene(buildScene(), state.data[state.tf]);
  tradeLines.forEach(l => series.removePriceLine(l)); tradeLines = [];
  const t = activeTrade(); if (!t) return;
  const long = t.dir === 'LONG', add = (price, color, title, w) => tradeLines.push(series.createPriceLine({ price, color, lineWidth: w, lineStyle: 0, title, axisLabelVisible: true }));
  add(t.entry, long ? COL.bull : COL.bear, t.dir + ' ENTRY', 2); add(t.sl, COL.bear, 'STOP LOSS', 2);
  t.tps.forEach((p, i) => add(p, COL.bull, 'TP' + (i + 1), 1));
}
let tradeLines = [];
function zoneRows() {
  const ftf = $('ftf').value, act = $('activeOnly').checked, rows = [];
  TFS.forEach(tf => { if (ftf !== 'all' && ftf !== tf) return; const a = state.an[tf];
    [...a.obs, ...a.fvgs, ...a.eqs].forEach(z => rows.push({ tf, ...z }));
      a.disp.slice(-10).forEach(z => rows.push({ tf, ...z, active: z.idx >= state.closed[tf].length - 15 })); });
  return rows.filter(z => !act || z.active).sort((x, y) => y.time - x.time);
}
function renderTable() {
  const p = state.panel, ftf = $('ftf').value;
  if (p === 'settings') { $('filters').style.display = 'none'; return renderSettings(); }
  $('filters').style.display = p === 'history' ? 'none' : 'flex';
  $('activeOnly').parentElement.style.display = p === 'zones' ? '' : 'none';
  let h = '';
  if (p === 'zones') {
    h = '<table><tr><th>TF</th><th>Type</th><th>Direction</th><th>Zone</th><th>Formed</th><th>Status</th></tr>' +
      zoneRows().map(z => `<tr><td>${z.tf}</td><td>${z.type === 'OB' ? (z.dir > 0 ? 'Bullish OB' : 'Bearish OB') : z.type}</td><td class="${cls(z.dir)}">${dirName(z.dir)}</td>
      <td>${z.type === 'DISP' ? z.size.toFixed(1) + 'x body' : z.lo === z.hi ? f(z.lo) : f(z.lo) + ' – ' + f(z.hi)}</td><td>${tstr(z.time)}</td><td>${z.active ? 'active' : (z.type === 'DISP' ? 'old' : z.type.startsWith('EQ') ? 'swept' : z.type === 'OB' ? 'mitigated' : 'filled')}</td></tr>`).join('') + '</table>';
  } else if (p === 'events') {
    const rows = [];
    TFS.forEach(tf => { if (ftf !== 'all' && ftf !== tf) return; const a = state.an[tf];
      a.events.forEach(e => rows.push({ tf, time: e.time, name: e.kind, dir: e.dir, lvl: f(e.level) }));
      a.sweeps.forEach(s => rows.push({ tf, time: s.time, name: 'Sweep ' + s.label, dir: s.dir, lvl: f(s.lo) })); });
    h = '<table><tr><th>TF</th><th>Event</th><th>Direction</th><th>Level</th><th>Time</th></tr>' +
      rows.sort((x, y) => y.time - x.time).slice(0, 150).map(r => `<tr><td>${r.tf}</td><td>${r.name}</td><td class="${cls(r.dir)}">${dirName(r.dir)}</td><td>${r.lvl}</td><td>${tstr(r.time)}</td></tr>`).join('') + '</table>';
  } else {
    const hs = state.hist || [];
    h = hs.length ? '<table><tr><th>Signal time</th><th>Dir</th><th>Entry</th><th>SL</th><th>TP1</th><th>TP2</th><th>TP3</th><th>R:R</th><th>Result</th><th>Setup</th></tr>' +
      hs.map(x => `<tr><td>${tstr(x.time, true)}</td><td class="${x.dir}"><b>${x.dir}</b></td><td>${f(x.entry)}</td><td>${f(x.sl)}</td>${x.tps.map(t => `<td>${f(t)}</td>`).join('')}<td>1:${(x.rrs || [1, 2, 3]).join('/')}</td><td>${x.status}</td><td>${x.setup || ''}${x.alerts && Object.keys(x.alerts).length ? '<br><small>' + Object.entries(x.alerts).map(([k, v]) => k + ': ' + v).join(' | ') + '</small>' : ''}</td></tr>`).join('') + '</table>'
      : '<div style="padding:16px;color:#8b949e">No signals yet. History is saved in this browser while the dashboard is open.</div>';
  }
  $('table').innerHTML = h;
}
document.querySelectorAll('#tfs button').forEach(b => b.onclick = () => {
  document.querySelectorAll('#tfs button').forEach(x => x.classList.toggle('on', x === b));
  state.tf = b.dataset.tf; if (state.data[state.tf]) { render(); chart.timeScale().fitContent(); } });
document.querySelectorAll('.ptabs button').forEach(b => b.onclick = () => {
  document.querySelectorAll('.ptabs button').forEach(x => x.classList.toggle('on', x === b));
  state.panel = b.dataset.p; renderTable(); });
$('logout').onclick = async () => { try { await api('/api/logout', {}); } catch {} location.replace('/login'); };
['ftf', 'activeOnly'].forEach(id => $(id).onchange = renderTable);
document.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => { view.mode = b.dataset.mode; saveView(); });
document.querySelectorAll('.tg input[data-k]').forEach(i => i.onchange = () => { view[i.dataset.k] = i.checked; saveView(); });
function saveView() {
  localStorage.setItem(VK, JSON.stringify(view));
  document.querySelectorAll('[data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === view.mode));
  document.querySelectorAll('.tg input[data-k]').forEach(i => { i.checked = !!view[i.dataset.k]; i.parentElement.classList.toggle('off', view.mode !== 'full' && !['fvg', 'ob'].includes(i.dataset.k)); });
  if (state.data[state.tf]) drawZones();
}
saveView();
Overlay.init(chart, series, $('overlay'));
refresh().then(() => { chart.timeScale().fitContent(); chart.timeScale().applyOptions({ rightOffset: 5 }); });
setInterval(refresh, 3000);


// ---- notification settings (Web Push + Telegram). Secrets never reach the browser.
const b64 = k => { const p = '='.repeat((4 - k.length % 4) % 4), r = atob((k + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(r, c => c.charCodeAt(0)); };
let swReg = null;
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').then(r => { swReg = r; }).catch(() => {});
async function thisDevice() { try { const r = await navigator.serviceWorker.ready; return await r.pushManager.getSubscription(); } catch { return null; } }
async function renderSettings() {
  const el = $('table'); el.innerHTML = '<div class="set">Loading…</div>';
  const st = await get('/api/settings'), sub = await thisDevice();
  const supported = 'serviceWorker' in navigator && 'PushManager' in window, perm = supported ? Notification.permission : 'unsupported';
  el.innerHTML = `<div class="set">
   <div><h4>Signal rules</h4><div class="note">Strict confirmation only: 1h bias + 15m/5m filters + 1m sweep, BOS/CHoCH with displacement, retest and closed-candle confirmation. Alerts are sent only for confirmed LONG/SHORT, once per setup. Analysis only - nothing is ever traded.</div></div>
   <div><h4>Mobile push</h4>
    <div class="row"><label><input type="checkbox" id="pushGlobal" ${st.push.enabled ? 'checked' : ''}> Push alerts enabled (server)</label></div>
    <div class="row"><span>This device: <b class="${sub ? 'ok' : 'bad'}">${sub ? 'subscribed' : 'not subscribed'}</b> (permission: ${perm}) &middot; ${st.push.devices} device(s) total</span></div>
    <div class="row"><button id="pushOn" ${sub || !supported ? 'disabled' : ''}>Enable on this device</button><button id="pushOff" ${sub ? '' : 'disabled'}>Disable on this device</button><button id="pushTest">Send test notification</button></div>
    ${supported ? '' : '<div class="note bad">Push not supported in this browser. On Android use Chrome and install the app (menu > Install app).</div>'}
    <div class="note" id="pushMsg"></div></div>
   <div><h4>Telegram</h4>
    <div class="row"><span>Bot: <b class="${st.telegram.configured ? 'ok' : 'bad'}">${st.telegram.configured ? 'configured' : 'not configured (set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID on the server)'}</b></span></div>
    <div class="row"><label><input type="checkbox" id="tgOn" ${st.telegram.enabled ? 'checked' : ''}> Telegram alerts enabled</label><button id="tgTest">Send test message</button></div>
    <div class="note" id="tgMsg"></div></div>
   ${st.storage === 'ephemeral' ? '<div class="note">Storage is ephemeral: history and push subscriptions reset on redeploy unless a volume is mounted and DATA_DIR is set.</div>' : ''}
  </div>`;
  const say = (id, t, ok) => { const e = $(id); e.textContent = t; e.className = 'note ' + (ok ? 'ok' : 'bad'); };
  $('pushGlobal').onchange = e => api('/api/settings', { pushEnabled: e.target.checked });
  $('tgOn').onchange = e => api('/api/settings', { telegramEnabled: e.target.checked });
  $('pushOn').onclick = async () => {
    try {
      if (await Notification.requestPermission() !== 'granted') return say('pushMsg', 'Notification permission was not granted', false);
      const reg = await navigator.serviceWorker.ready;
      const s2 = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(st.push.vapidPublicKey) });
      await api('/api/push/subscribe', { subscription: s2.toJSON() }); renderSettings();
    } catch (e) { say('pushMsg', 'Could not enable: ' + e.message, false); }
  };
  $('pushOff').onclick = async () => { try { const s2 = await thisDevice(); if (s2) { await api('/api/push/unsubscribe', { endpoint: s2.endpoint }); await s2.unsubscribe(); } renderSettings(); } catch (e) { say('pushMsg', e.message, false); } };
  $('pushTest').onclick = async () => { try { const r = await api('/api/push/test', {}); say('pushMsg', 'Test sent to ' + r.sent + ' device(s)', true); } catch (e) { say('pushMsg', e.message, false); } };
  $('tgTest').onclick = async () => { try { await api('/api/telegram/test', {}); say('tgMsg', 'Test message sent', true); } catch (e) { say('tgMsg', e.message, false); } };
}
