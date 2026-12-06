// Server-side scanner: runs the strict 1m scalp engine on CLOSED candles every few seconds,
// records each setup once (by key) and sends alerts, whether or not a browser is open.
const SMC = require('../public/smc.js');
const store = require('./store');
const notify = require('./notify');
const SEC = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600 };
let status = { lastScan: 0, error: null, signal: null };
const MAX_AGE = 120; // never alert for a signal older than this (guards against restarts replaying old setups)

async function scan(getCandles) {
  const now = Math.floor(Date.now() / 1000), an = {}, cd = {};
  for (const tf of Object.keys(SEC)) {
    cd[tf] = SMC.closed(await getCandles(tf), SEC[tf], now);
    an[tf] = SMC.analyze(cd[tf], tf === '1m' ? 2 : 3);
  }
  const s = SMC.scalp(an['1h'], an['15m'], an['5m'], an['1m'], cd['1m']);
  status = { lastScan: Date.now(), error: null, signal: pub(s) };
  // outcome tracking for open signals
  store.data.history.forEach(h => { if (!h.closed) { const e = SMC.evaluate(h, cd['1m']); if (e.status !== h.status) { Object.assign(h, e); store.save(); } } });
  if (s.dir === 'WAIT') return;
  if (store.data.history.some(h => h.key === s.key)) return;       // duplicate setup
  if (now - s.time > MAX_AGE) return;
  const rec = { key: s.key, time: s.time, dir: s.dir, entry: s.entry, sl: s.sl, tps: s.tps, rrs: s.rrs, setup: s.setup, zone: s.zone, checks: s.checks, hits: 0, closed: false, status: 'OPEN', alerts: {} };
  store.data.history.unshift(rec); store.data.history.length = Math.min(store.data.history.length, 300); store.save();  // record BEFORE sending => no duplicate alerts
  rec.alerts = await notify.sendSignal(s).catch(e => ({ error: e.message }));
  store.save();
  console.log('signal', s.dir, s.key, JSON.stringify(rec.alerts));
}
const pub = s => ({ dir: s.dir, zone: s.zone, reasons: s.reasons, checks: s.checks, entry: s.entry, sl: s.sl, tps: s.tps, rrs: s.rrs, time: s.time, setup: s.setup });
function start(getCandles) {
  const tick = () => scan(getCandles).catch(e => { status.error = e.message; }).finally(() => setTimeout(tick, 3000));
  tick();
}
module.exports = { start, scan, getStatus: () => status };
