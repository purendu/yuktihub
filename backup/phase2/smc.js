// SMC / ICT analysis engine. Pure functions; works in browser and Node.
(function (root) {
  const EQ_TOL = 0.0008;

  function swings(d, n = 3) {
    const s = [];
    for (let i = n; i < d.length - n; i++) {
      let h = true, l = true;
      for (let j = 1; j <= n; j++) {
        if (d[i].high <= d[i - j].high || d[i].high <= d[i + j].high) h = false;
        if (d[i].low >= d[i - j].low || d[i].low >= d[i + j].low) l = false;
      }
      if (h) s.push({ i, type: 'H', price: d[i].high, time: d[i].time });
      if (l) s.push({ i, type: 'L', price: d[i].low, time: d[i].time });
    }
    return s;
  }

  function analyze(d, SW = 3) {
    const sw = swings(d, SW), px = d[d.length - 1].close;
    const confirmAt = {};
    sw.forEach(s => (confirmAt[s.i + SW] = confirmAt[s.i + SW] || []).push(s));

    // ---- Structure: BOS / CHoCH
    const events = [];
    let trend = 0, lastH = null, lastL = null;
    for (let i = 0; i < d.length; i++) {
      (confirmAt[i] || []).forEach(s => (s.type === 'H' ? (lastH = s) : (lastL = s)));
      if (lastH && d[i].close > lastH.price) {
        events.push({ kind: trend < 0 ? 'CHoCH' : 'BOS', dir: 1, idx: i, time: d[i].time, level: lastH.price, fromIdx: lastH.i, fromTime: lastH.time });
        trend = 1; lastH = null;
      } else if (lastL && d[i].close < lastL.price) {
        events.push({ kind: trend > 0 ? 'CHoCH' : 'BOS', dir: -1, idx: i, time: d[i].time, level: lastL.price, fromIdx: lastL.i, fromTime: lastL.time });
        trend = -1; lastL = null;
      }
    }

    // ---- Order blocks (last opposite candle before the break)
    const obs = [];
    events.forEach(e => {
      for (let j = e.idx - 1; j >= Math.max(0, e.idx - 20); j--) {
        const bull = d[j].close > d[j].open;
        if ((e.dir === 1 && !bull) || (e.dir === -1 && bull)) {
          const k = d.slice(e.idx + 1).findIndex(x => (e.dir === 1 ? x.close < d[j].low : x.close > d[j].high));
          const mit = k >= 0, brIdx = mit ? e.idx + 1 + k : -1;
          obs.push({ type: 'OB', dir: e.dir, lo: d[j].low, hi: d[j].high, time: d[j].time, origin: e.kind, evIdx: e.idx, evTime: e.time, active: !mit, brIdx });
          break;
        }
      }
    });

    // ---- Breaker blocks: an order block that failed (closed through) flips polarity
    const breakers = obs.filter(o => o.brIdx >= 0).map(o => {
      const dir = -o.dir, inv = d.slice(o.brIdx + 1).some(x => (dir === 1 ? x.close < o.lo : x.close > o.hi));
      return { type: 'BB', dir, lo: o.lo, hi: o.hi, time: d[o.brIdx].time, fromTime: d[o.brIdx].time, active: !inv };
    });

    // ---- Fair value gaps
    const fvgs = [];
    for (let i = 2; i < d.length; i++) {
      const a = d[i - 2], c = d[i];
      if (c.low > a.high && (c.low - a.high) / px > 0.0002) {
        const filled = d.slice(i + 1).some(x => x.low <= a.high);
        fvgs.push({ type: 'FVG', dir: 1, lo: a.high, hi: c.low, time: d[i - 1].time, idx: i, active: !filled });
      } else if (c.high < a.low && (a.low - c.high) / px > 0.0002) {
        const filled = d.slice(i + 1).some(x => x.high >= a.low);
        fvgs.push({ type: 'FVG', dir: -1, lo: c.high, hi: a.low, time: d[i - 1].time, idx: i, active: !filled });
      }
    }

    // ---- Equal highs / lows
    const eqs = [];
    [['H', 'EQH'], ['L', 'EQL']].forEach(([t, name]) => {
      const pts = sw.filter(s => s.type === t).slice(-14);
      const used = new Set();
      for (let a = 0; a < pts.length; a++) for (let b = a + 1; b < pts.length; b++) {
        if (used.has(a)) continue;
        if (Math.abs(pts[a].price - pts[b].price) / pts[a].price < EQ_TOL) {
          used.add(a); used.add(b);
          const level = t === 'H' ? Math.max(pts[a].price, pts[b].price) : Math.min(pts[a].price, pts[b].price);
          const swept = d.slice(pts[b].i + 1).some(x => (t === 'H' ? x.high > level : x.low < level));
          eqs.push({ type: name, dir: t === 'H' ? -1 : 1, lo: level, hi: level, time: pts[b].time, fromTime: pts[a].time, active: !swept });
        }
      }
    });

    // ---- Liquidity sweeps (wick through a swing/equal level, close back inside)
    const sweeps = [];
    sw.slice(-30).forEach(s => {
      for (let k = s.i + SW + 1; k < d.length; k++) {
        const x = d[k], br = s.type === 'H' ? x.high > s.price : x.low < s.price;
        if (!br) continue;
        const back = s.type === 'H' ? x.close < s.price : x.close > s.price;
        if (back) {
          const isEq = eqs.some(q => Math.abs(q.lo - s.price) / s.price < EQ_TOL);
          sweeps.push({ type: 'SWEEP', dir: s.type === 'H' ? -1 : 1, lo: s.price, hi: s.price, time: x.time, idx: k, fromTime: s.time,
            label: (s.type === 'H' ? 'Buy-side' : 'Sell-side') + (isEq ? ' (equal lvl)' : ''), active: false });
        }
        break;
      }
    });

    // ---- ICT: dealing range, premium/discount, equilibrium, OTE
    const H = [...sw].reverse().find(s => s.type === 'H'), L = [...sw].reverse().find(s => s.type === 'L');
    let ict = null;
    if (H && L) {
      const hi = Math.max(H.price, ...d.slice(H.i).map(x => x.high)), lo = Math.min(L.price, ...d.slice(L.i).map(x => x.low));
      const r = hi - lo, eq = lo + r / 2;
      const ote = trend >= 0 ? { hi: hi - 0.62 * r, lo: hi - 0.79 * r } : { lo: lo + 0.62 * r, hi: lo + 0.79 * r };
      ict = { fromTime: Math.min(H.time, L.time), high: hi, low: lo, eq, ote, zone: px > eq ? 'premium' : 'discount', inOte: px >= ote.lo && px <= ote.hi };
    }
    // ---- Displacement: large, full-bodied candle vs. recent average body
    const disp = [];
    for (let i = 20; i < d.length; i++) {
      let avg = 0; for (let j = i - 20; j < i; j++) avg += Math.abs(d[j].close - d[j].open); avg /= 20;
      const body = Math.abs(d[i].close - d[i].open), rng = d[i].high - d[i].low;
      if (avg > 0 && body >= 1.5 * avg && rng > 0 && body / rng >= 0.6)
        disp.push({ type: 'DISP', dir: d[i].close > d[i].open ? 1 : -1, idx: i, time: d[i].time, lo: d[i].low, hi: d[i].high, size: body / avg });
    }
    return { px, trend, swings: sw, events, obs, breakers, fvgs, eqs, sweeps, disp, ict };
  }

  const bias = t => (t > 0 ? 'BULLISH' : t < 0 ? 'BEARISH' : 'NEUTRAL');

  // ---- Multi-timeframe signal
  function signal(a1h, a15, a5) {
    const px = a5.px, t = a1h.trend;
    const out = { dir: 'WAIT', reasons: [], mtf: { '1h': a1h.trend, '15m': a15.trend, '5m': a5.trend } };
    if (!a1h.ict || !a15.ict) { out.reasons.push('Not enough structure yet'); return out; }
    if (t === 0 || a15.trend !== t || a5.trend !== t) {
      out.reasons.push(`Timeframes not aligned (1h ${bias(a1h.trend)}, 15m ${bias(a15.trend)}, 5m ${bias(a5.trend)})`);
      return out;
    }
    const long = t > 0, ict = a15.ict;
    if (long ? ict.zone !== 'discount' : ict.zone !== 'premium') {
      out.reasons.push(`Aligned ${long ? 'bullish' : 'bearish'}, but price is in ${ict.zone}; waiting for pullback to ${long ? 'discount' : 'premium'}`);
      return out;
    }
    const inZ = z => z.active && z.dir === t && px >= z.lo && px <= z.hi;
    const ob = [...a15.obs, ...a5.obs].find(inZ), fvg = [...a15.fvgs, ...a5.fvgs].find(inZ);
    const recentSweep = a5.sweeps.concat(a15.sweeps).find(s => s.dir === t && s.idx >= 0 && s.time >= a5.swings.at(-1).time - 3600 * 3);
    const conf = [];
    if (ict.inOte) conf.push('Price in OTE (62-79%)');
    if (ob) conf.push('Inside active ' + (long ? 'bullish' : 'bearish') + ' order block');
    if (fvg) conf.push('Inside unfilled FVG');
    if (recentSweep) conf.push(recentSweep.label + ' liquidity sweep');
    if (!ict.inOte && !ob && !fvg) {
      out.reasons.push(`Aligned and in ${ict.zone}; waiting for entry in OTE ${fmt(ict.ote.lo)}-${fmt(ict.ote.hi)} or an OB/FVG`);
      return out;
    }
    const buf = px * 0.0005, entry = px;
    let sl;
    if (ob) sl = long ? ob.lo - buf : ob.hi + buf;
    else {
      const s5 = [...a5.swings].reverse().find(s => long ? s.type === 'L' && s.price < px : s.type === 'H' && s.price > px);
      sl = s5 ? (long ? s5.price - buf : s5.price + buf) : (long ? ict.low - buf : ict.high + buf);
    }
    const risk = Math.abs(entry - sl);
    if (!(risk > 0) || risk / px > 0.05) { out.reasons.push('Stop distance invalid or too wide; skipping'); return out; }
    const cand = (long ? [ict.eq, ict.high, ict.high + 0.272 * (ict.high - ict.low)] : [ict.eq, ict.low, ict.low - 0.272 * (ict.high - ict.low)])
      .filter(p => long ? p > entry + risk : p < entry - risk).sort((a, b) => long ? a - b : b - a);
    const tps = [];
    cand.forEach(p => { if (tps.length < 3 && (!tps.length || Math.abs(p - tps.at(-1)) > risk * 0.5)) tps.push(p); });
    [1.5, 2.5, 4].forEach(m => {
      const p = long ? entry + risk * m : entry - risk * m;
      if (tps.length < 3 && (!tps.length || (long ? p > tps.at(-1) : p < tps.at(-1)))) tps.push(p);
    });
    while (tps.length < 3) tps.push(tps.at(-1) + (long ? 1 : -1) * risk);
    Object.assign(out, { dir: long ? 'LONG' : 'SHORT', entry, sl, tps, rr: Math.abs(tps[0] - entry) / risk, confluence: conf });
    out.reasons = ['1h, 15m and 5m structure aligned ' + (long ? 'bullish' : 'bearish'), `Price in ${ict.zone} of 15m range`, ...conf];
    return out;
  }

  // Keep only fully closed candles (candle opens at `time`, closes at time + tfSec).
  const closed = (d, tfSec, nowSec) => d.filter(c => c.time + tfSec <= nowSec);

  // ---- 1m scalping signal: HTF filters + 1m sweep -> BOS/CHoCH + displacement -> retest of OB/FVG -> confirmation close.
  // d1 must contain CLOSED 1m candles only; a1 = analyze(d1, 2).
  function scalp(a1h, a15, a5, a1, d1) {
    const t = a1h.trend, last = d1.length - 1, px = d1[last].close;
    const out = { dir: 'WAIT', reasons: [], checks: [], mtf: { '1h': a1h.trend, '15m': a15.trend, '5m': a5.trend } };
    const chk = (name, ok, detail) => out.checks.push({ name, ok: !!ok, detail: detail || '' });
    chk('1h bias', t !== 0, bias(a1h.trend));
    chk('15m filter', t !== 0 && a15.trend === t, bias(a15.trend));
    chk('5m filter', t !== 0 && a5.trend === t, bias(a5.trend));
    const fail = m => { out.reasons = [m]; return out; };
    if (t === 0 || a15.trend !== t || a5.trend !== t)
      return fail(`Filters not aligned (1h ${bias(a1h.trend)}, 15m ${bias(a15.trend)}, 5m ${bias(a5.trend)})`);
    const long = t > 0, W = 45;
    const sweep = [...a1.sweeps].reverse().find(s => s.dir === t && s.idx >= last - W);
    chk('1m liquidity sweep', sweep, sweep ? sweep.label : 'none in last 45m');
    if (!sweep) return fail(`Aligned ${long ? 'bullish' : 'bearish'}; waiting for 1m ${long ? 'sell' : 'buy'}-side liquidity sweep`);
    const wick = long ? d1[sweep.idx].low : d1[sweep.idx].high;
    const invalid = d1.slice(sweep.idx + 1).some(c => long ? c.close < wick : c.close > wick);
    const ev = [...a1.events].reverse().find(e => e.dir === t && e.idx >= sweep.idx && e.idx >= last - W);
    chk('1m BOS/CHoCH', ev && !invalid, ev ? ev.kind : 'none after sweep');
    if (invalid) return fail('Sweep invalidated (closed beyond the sweep extreme)');
    if (!ev) return fail('Sweep seen; waiting for 1m BOS/CHoCH in trade direction');
    const dp = [...a1.disp].reverse().find(x => x.dir === t && x.idx >= ev.idx - 2 && x.idx <= ev.idx);
    chk('Displacement', dp, dp ? dp.size.toFixed(1) + 'x avg body' : 'none');
    if (!dp) return fail(`${ev.kind} without displacement; skipping weak break`);
    const stillOk = z => !d1.slice(ev.idx + 1).some(c => long ? c.close < z.lo : c.close > z.hi);
    const zones = [...a1.obs.filter(o => o.dir === t && o.evIdx === ev.idx).map(o => ({ ...o, kind: 'OB' })),
      ...a1.fvgs.filter(g => g.dir === t && g.idx >= ev.idx - 3 && g.idx <= ev.idx + 1).map(g => ({ ...g, kind: 'FVG' }))].filter(stillOk);
    chk('OB / FVG zone', zones.length, zones.map(z => z.kind).join('+') || 'none');
    if (!zones.length) return fail('No valid 1m order block or FVG to retest');
    const lc = d1[last];
    const touched = zones.filter(z => lc.low <= z.hi && lc.high >= z.lo);
    const dirCandle = long ? lc.close > lc.open : lc.close < lc.open;
    const okClose = touched.length && dirCandle && last > ev.idx && (long ? lc.close >= Math.min(...touched.map(z => z.lo)) : lc.close <= Math.max(...touched.map(z => z.hi)));
    chk('Retest + confirmation close', okClose, okClose ? 'closed ' + (long ? 'bullish' : 'bearish') + ' in zone' : touched.length ? 'in zone, no confirming close yet' : 'price not in zone');
    if (!okClose) {
      const z = zones[0];
      return fail(`Waiting for retest of 1m ${z.kind} ${fmt(z.lo)}-${fmt(z.hi)} and a ${long ? 'bullish' : 'bearish'} candle close`);
    }
    const zz = touched[0], buf = px * 0.0003, minRisk = px * 0.0006, entry = lc.close;
    let sl = long ? Math.min(wick, zz.lo) - buf : Math.max(wick, zz.hi) + buf;
    if (Math.abs(entry - sl) < minRisk) sl = long ? entry - minRisk : entry + minRisk;
    const risk = Math.abs(entry - sl);
    if (risk / px > 0.006) return fail('Stop too wide for a scalp (' + (risk / px * 100).toFixed(2) + '%); skipping');
    const block = (long ? a5.swings.filter(s => s.type === 'H' && s.price > entry) : a5.swings.filter(s => s.type === 'L' && s.price < entry))
      .map(s => Math.abs(s.price - entry)).sort((a, b) => a - b)[0];
    chk('Room to target (5m)', !block || block >= risk, block ? (block / risk).toFixed(1) + 'R to 5m swing' : 'clear');
    if (block && block < risk) return fail('Nearest 5m swing is closer than 1R; not enough room');
    const tps = [1, 2, 3].map(m => (long ? entry + risk * m : entry - risk * m));
    Object.assign(out, { dir: long ? 'LONG' : 'SHORT', entry, sl, tps, risk, rrs: [1, 2, 3], rr: 1,
      zone: { kind: zz.kind, lo: zz.lo, hi: zz.hi }, time: lc.time + 60, candleTime: lc.time, key: `${long ? 'L' : 'S'}-${ev.time}`,
      setup: `${sweep.label} sweep > ${ev.kind} > ${dp.size.toFixed(1)}x displacement > ${zz.kind} retest` });
    out.reasons = ['Filters aligned: 1h, 15m, 5m ' + (long ? 'bullish' : 'bearish'), 'Setup: ' + out.setup, 'Entry on closed 1m candle'];
    return out;
  }

  // ---- Outcome tracking for history entries
  function evaluate(sig, candles) {
    const long = sig.dir === 'LONG';
    let hits = 0, closed = false, sl = false;
    for (const c of candles) {
      if (c.time <= sig.time) continue;
      if (long ? c.low <= sig.sl : c.high >= sig.sl) { sl = true; closed = true; break; }
      while (hits < 3 && (long ? c.high >= sig.tps[hits] : c.low <= sig.tps[hits])) hits++;
      if (hits === 3) { closed = true; break; }
    }
    return { hits, closed, sl, status: sl ? (hits ? `TP${hits} then SL` : 'SL hit') : hits === 3 ? 'TP3 hit' : hits ? `TP${hits} hit` : 'OPEN' };
  }

  function fmt(n) { return Math.round(n).toLocaleString('en-US'); }
  const api = { analyze, signal, scalp, closed, evaluate, swings, bias, fmt };
  if (typeof module !== 'undefined') module.exports = api; else root.SMC = api;
})(typeof window !== 'undefined' ? window : globalThis);
