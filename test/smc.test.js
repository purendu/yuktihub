// 1) Live connectivity + engine test against the real Delta Exchange India public API.
// 2) Deterministic synthetic test that the 1m scalp setup fires exactly when expected.
const SMC = require('../public/smc.js');
const assert = require('assert');
const BASE = process.env.DELTA_BASE_URL || 'https://api.india.delta.exchange';
const TFS = [['1m', 60], ['5m', 300], ['15m', 900], ['1h', 3600]];

function synthetic() {
  const d = []; let t = 1_700_000_000, p = 100;
  const K = x => 100 + (x - 100) * 0.25; // compress moves to a realistic scalp scale (~0.3%)
  const add = (o, c, h, l) => d.push({ time: t += 60, open: K(o), close: K(c), high: K(h ?? Math.max(o, c) + 0.05), low: K(l ?? Math.min(o, c) - 0.05) });
  // choppy range 99.6..100.4 with alternating small candles
  for (let i = 0; i < 40; i++) { const up = i % 2 === 0, o = 100 + (i % 7 - 3) * 0.1; add(o, o + (up ? 0.08 : -0.08)); }
  // downswing to a clear swing low ~99.0
  add(100, 99.7); add(99.7, 99.4); add(99.4, 99.2); add(99.2, 99.05, 99.25, 99.0); add(99.05, 99.3, 99.32, 99.2); add(99.3, 99.5); add(99.5, 99.6); add(99.6, 99.55); add(99.55, 99.65);
  // sweep: wick below 99.0 and close back above
  add(99.6, 99.3); add(99.3, 99.1); add(99.1, 99.2, 99.25, 98.8);
  // displacement up through prior lower-high (BOS/CHoCH) leaving a gap
  add(99.2, 99.9, 99.92, 99.19); add(99.9, 100.6, 100.62, 99.95);
  add(100.6, 100.5); add(100.5, 100.55);
  // retest into zone, bullish close
  add(100.5, 99.9, 100.5, 99.85); add(99.9, 100.1, 100.12, 99.85);
  return d;
}

(async () => {
  // ---- synthetic
  const d = synthetic(), a1 = SMC.analyze(d, 2), bull = { trend: 1, swings: [] };
  let best = null;
  for (let n = d.length - 6; n <= d.length; n++) { // evaluate each closed-candle prefix as the live loop would
    const sub = d.slice(0, n), s = SMC.scalp(bull, bull, bull, SMC.analyze(sub, 2), sub);
    if (s.dir !== 'WAIT') { best = best || s; console.log('synthetic fired at candle', n, s.dir, s.key); }
  }
  console.log('synthetic:', JSON.stringify(SMC.scalp(bull, bull, bull, a1, d).reasons));
  assert(best, 'synthetic bullish setup did not fire');
  assert(best.sl < best.entry && best.entry < best.tps[0] && best.tps[0] < best.tps[1] && best.tps[1] < best.tps[2]);
  assert(SMC.scalp({ trend: -1, swings: [] }, bull, bull, a1, d).dir === 'WAIT', 'must not fire against 1h bias');
  console.log('synthetic OK', JSON.stringify({ e: best.entry, sl: best.sl, tps: best.tps }));

  // ---- live
  const now = Math.floor(Date.now() / 1000), an = {}, cd = {};
  for (const [tf, s] of TFS) {
    const j = await (await fetch(`${BASE}/v2/history/candles?resolution=${tf}&symbol=BTCUSD&start=${now - s * 500}&end=${now}`)).json();
    if (!j.success || j.result.length < 100) throw new Error(tf + ' candles failed: ' + JSON.stringify(j).slice(0, 200));
    const raw = j.result.map(r => ({ time: r.time, open: +r.open, high: +r.high, low: +r.low, close: +r.close })).sort((a, b) => a.time - b.time);
    const age = now - raw.at(-1).time; if (age > s * 3) throw new Error(tf + ' stale by ' + age + 's');
    cd[tf] = SMC.closed(raw, s, now); an[tf] = SMC.analyze(cd[tf], tf === '1m' ? 2 : 3);
    const a = an[tf];
    console.log(tf, 'candles', raw.length, 'last', raw.at(-1).close, 'age', age + 's', '| BOS/CHoCH', a.events.length, 'OB', a.obs.length, 'FVG', a.fvgs.length, 'sweeps', a.sweeps.length, 'disp', a.disp.length);
  }
  const s = SMC.scalp(an['1h'], an['15m'], an['5m'], an['1m'], cd['1m']);
  console.log('live scalp signal:', s.dir, s.reasons[0]);
  console.log('OK');
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
