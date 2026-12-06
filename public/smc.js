// SMC / ICT analysis engine. Pure functions; works in browser and Node.
(function (root) {
  const EQ_TOL = 0.0008;

  // ---- Default configuration (overridable by caller)
  const DEFAULT_CFG = {
    swingBars: 3,
    displacementMult: 1.5,
    minBodyToRange: 0.6,
    atrPeriod: 14,
    atrMult: 1.0,
    eqTol: 0.0008,
    fvgMinGapPct: 0.0002,
    obLookback: 20,
    bufPct: 0.0003,
    minRiskPct: 0.0006,
    riskMaxPct: 0.006,
    sweepLookback: 45,
  };

  function mergeCfg(userCfg) { const c = { ...DEFAULT_CFG }; if (userCfg) for (const k in userCfg) c[k] = userCfg[k]; return c; }

  // ---- Candle helpers
  function body(c) { return Math.abs(c.close - c.open); }
  function upperWick(c) { return c.high - Math.max(c.open, c.close); }
  function lowerWick(c) { return Math.min(c.open, c.close) - c.low; }
  function range(c) { return c.high - c.low; }

  // ATR (simple moving average of true range)
  function atr(d, period) {
    if (d.length < 2) return 0;
    const tr = [];
    for (let i = 1; i < d.length; i++) {
      const prevClose = d[i - 1].close;
      tr.push(Math.max(d[i].high - d[i].low, Math.abs(d[i].high - prevClose), Math.abs(d[i].low - prevClose)));
    }
    const start = Math.max(0, tr.length - period);
    let sum = 0; for (let i = start; i < tr.length; i++) sum += tr[i];
    return sum / (tr.length - start);
  }

  function validateOHLC(c) {
    return c && typeof c.open === 'number' && typeof c.high === 'number' &&
      typeof c.low === 'number' && typeof c.close === 'number' &&
      isFinite(c.open) && isFinite(c.high) && isFinite(c.low) && isFinite(c.close) &&
      c.high >= c.open && c.high >= c.close && c.low <= c.open && c.low <= c.close && c.high >= c.low;
  }

  function cleanCandles(d) {
    const sorted = [...d].sort((a, b) => a.time - b.time);
    const byTime = new Map();
    for (const c of sorted) {
      if (validateOHLC(c)) byTime.set(c.time, c);
    }
    return [...byTime.values()].sort((a, b) => a.time - b.time);
  }

  function swings(d, n = 3) {
    const s = [];
    for (let i = n; i < d.length - n; i++) {
      let h = true, l = true;
      for (let j = 1; j <= n; j++) {
        if (d[i].high <= d[i - j].high || d[i].high <= d[i + j].high) h = false;
        if (d[i].low >= d[i - j].low || d[i].low >= d[i + j].low) l = false;
      }
      if (h) s.push({ i, type: 'H', price: d[i].high, time: d[i].time, external: false });
      if (l) s.push({ i, type: 'L', price: d[i].low, time: d[i].time, external: false });
    }
    return s;
  }

  function analyze(d, SW = 3, cfg = null) {
    const c = mergeCfg(cfg);
    const clean = cleanCandles(d);
    if (clean.length === 0) return { px: 0, trend: 0, swings: [], events: [], obs: [], breakers: [], fvgs: [], eqs: [], bsl: [], ssl: [], sweeps: [], disp: [], ict: null };
    const px = clean[clean.length - 1].close;
    const sw = swings(clean, c.swingBars);

    // Confirmation replay: a swing at index i is confirmed at candle i + SW (its close).
    // Re-process confirms so that early closes within the window are not missed.
    const confirmAt = {};
    sw.forEach(s => { const ci = s.i + c.swingBars; confirmAt[ci] = confirmAt[ci] || []; confirmAt[ci].push(s); });

    // ---- Structure: BOS / CHoCH (close-based confirmation; both directions can fire per candle)
    const events = [];
    let trend = 0, lastH = null, lastL = null;
    for (let i = 0; i < clean.length; i++) {
      const confirms = confirmAt[i] || [];
      confirms.forEach(s => { s.type === 'H' ? lastH = s : lastL = s; });
      if (lastH && clean[i].close > lastH.price) {
        events.push({ kind: trend < 0 ? 'CHoCH' : 'BOS', dir: 1, idx: i, time: clean[i].time, level: lastH.price, fromIdx: lastH.i, fromTime: lastH.time });
        lastH.external = true;
        trend = 1; lastH = null;
      }
      if (lastL && clean[i].close < lastL.price) {
        events.push({ kind: trend > 0 ? 'CHoCH' : 'BOS', dir: -1, idx: i, time: clean[i].time, level: lastL.price, fromIdx: lastL.i, fromTime: lastL.time });
        lastL.external = true;
        trend = -1; lastL = null;
      }
    }

    // ---- Order blocks: last opposite candle before the break, with displacement requirement
    const obs = [];
    events.forEach(e => {
      let best = null;
      for (let j = e.idx - 1; j >= Math.max(0, e.idx - c.obLookback); j--) {
        const bull = clean[j].close > clean[j].open;
        if ((e.dir === 1 && !bull) || (e.dir === -1 && bull)) {
          const breakCandle = clean[e.idx];
          const avgBody = (() => { let sum = 0, cnt = 0; for (let k = Math.max(0, j - 20); k < j; k++) { sum += body(clean[k]); cnt++; } return cnt > 0 ? sum / cnt : 0; })();
          const breakBody = body(breakCandle);
          const breakRange = range(breakCandle);
          const hasDisp = avgBody > 0 && breakBody >= c.displacementMult * avgBody && breakRange > 0 && breakBody / breakRange >= c.minBodyToRange;
          if (!hasDisp) continue;
          const k = clean.slice(e.idx + 1).findIndex(x => (e.dir === 1 ? x.close < clean[j].low : x.close > clean[j].high));
          const mit = k >= 0, brIdx = mit ? e.idx + 1 + k : -1;
          best = { type: 'OB', dir: e.dir, lo: clean[j].low, hi: clean[j].high, time: clean[j].time, origin: e.kind, evIdx: e.idx, evTime: e.time, active: !mit, brIdx, displacement: breakBody / Math.max(avgBody, 1) };
          break;
        }
      }
      if (best) obs.push(best);
    });

    // ---- Breaker blocks: an order block that failed (closed through) flips polarity
    const breakers = obs.filter(o => o.brIdx >= 0).map(o => {
      const dir = -o.dir, inv = clean.slice(o.brIdx + 1).some(x => (dir === 1 ? x.close < o.lo : x.close > o.hi));
      return { type: 'BB', dir, lo: o.lo, hi: o.hi, time: clean[o.brIdx].time, fromTime: clean[o.brIdx].time, active: !inv };
    });

    // ---- Fair value gaps: close-based mitigation (not wick touch)
    const fvgs = [];
    for (let i = 2; i < clean.length; i++) {
      const a = clean[i - 2], cnd = clean[i];
      if (cnd.low > a.high && (cnd.low - a.high) / px > c.fvgMinGapPct) {
        const filled = clean.slice(i + 1).some(x => x.close <= a.high);
        fvgs.push({ type: 'FVG', dir: 1, lo: a.high, hi: cnd.low, time: clean[i - 1].time, idx: i, active: !filled, candleTime: clean[i - 1].time, candleHigh: a.high, candleLow: cnd.low });
      } else if (cnd.high < a.low && (a.low - cnd.high) / px > c.fvgMinGapPct) {
        const filled = clean.slice(i + 1).some(x => x.close >= a.low);
        fvgs.push({ type: 'FVG', dir: -1, lo: cnd.high, hi: a.low, time: clean[i - 1].time, idx: i, active: !filled, candleTime: clean[i - 1].time, candleHigh: a.low, candleLow: cnd.high });
      }
    }

    // ---- Equal highs / lows (flat liquidity)
    const eqs = [];
    [['H', 'EQH'], ['L', 'EQL']].forEach(([t, name]) => {
      const pts = sw.filter(s => s.type === t).slice(-14);
      const used = new Set();
      for (let a = 0; a < pts.length; a++) for (let b = a + 1; b < pts.length; b++) {
        if (used.has(a)) continue;
        if (Math.abs(pts[a].price - pts[b].price) / pts[a].price < c.eqTol) {
          used.add(a); used.add(b);
          const level = t === 'H' ? Math.max(pts[a].price, pts[b].price) : Math.min(pts[a].price, pts[b].price);
          const swept = clean.slice(pts[b].i + 1).some(x => (t === 'H' ? x.close > level : x.close < level));
          eqs.push({ type: name, dir: t === 'H' ? -1 : 1, lo: level, hi: level, time: pts[b].time, fromTime: pts[a].time, active: !swept, candleTime: pts[b].time, candlePrice: level });
        }
      }
    });

    // ---- Separate BSL (buy-side, below price) and SSL (sell-side, above price) from equal levels
    const bsl = eqs.filter(e => e.dir === 1 && e.lo < px).map(e => ({ ...e, kind: 'BSL' }));
    const ssl = eqs.filter(e => e.dir === -1 && e.lo > px).map(e => ({ ...e, kind: 'SSL' }));
    // Also detect flat BSL/SSL from swings that are near-equal (not just strict EQ_TOL pairs)
    const swingHighs = sw.filter(s => s.type === 'H').slice(-20);
    const swingLows = sw.filter(s => s.type === 'L').slice(-20);
    for (let i = 0; i < swingHighs.length; i++) {
      for (let j = i + 1; j < swingHighs.length; j++) {
        if (Math.abs(swingHighs[i].price - swingHighs[j].price) / swingHighs[i].price < c.eqTol) {
          const level = Math.max(swingHighs[i].price, swingHighs[j].price);
          const swept = clean.slice(swingHighs[j].i + 1).some(x => x.close > level);
          if (!ssl.some(s => Math.abs(s.lo - level) / level < c.eqTol)) {
            ssl.push({ type: 'SSL', dir: -1, lo: level, hi: level, time: swingHighs[j].time, fromTime: swingHighs[i].time, active: !swept, candleTime: swingHighs[j].time, candlePrice: level });
          }
        }
      }
    }
    for (let i = 0; i < swingLows.length; i++) {
      for (let j = i + 1; j < swingLows.length; j++) {
        if (Math.abs(swingLows[i].price - swingLows[j].price) / swingLows[i].price < c.eqTol) {
          const level = Math.min(swingLows[i].price, swingLows[j].price);
          const swept = clean.slice(swingLows[j].i + 1).some(x => x.close < level);
          if (!bsl.some(s => Math.abs(s.lo - level) / level < c.eqTol)) {
            bsl.push({ type: 'BSL', dir: 1, lo: level, hi: level, time: swingLows[j].time, fromTime: swingLows[i].time, active: !swept, candleTime: swingLows[j].time, candlePrice: level });
          }
        }
      }
    }

    // ---- Liquidity sweeps: close-based confirmation (wick pierces, close returns inside)
    const sweeps = [];
    sw.slice(-30).forEach(s => {
      for (let k = s.i + c.swingBars + 1; k < clean.length; k++) {
        const x = clean[k];
        const br = s.type === 'H' ? x.high > s.price : x.low < s.price;
        if (!br) continue;
        const back = s.type === 'H' ? x.close < s.price : x.close > s.price;
        if (back) {
          const isEq = eqs.some(q => Math.abs(q.lo - s.price) / s.price < c.eqTol);
          sweeps.push({ type: 'SWEEP', dir: s.type === 'H' ? -1 : 1, lo: s.price, hi: s.price, time: x.time, idx: k, fromTime: s.time,
            label: (s.type === 'H' ? 'Buy-side' : 'Sell-side') + (isEq ? ' (equal lvl)' : ''), active: true, candleTime: x.time, sweepHigh: x.high, sweepLow: x.low, closePrice: x.close });
        }
        break;
      }
    });

    // ---- ICT: dealing range from confirmed EXTERNAL swing legs only
    const extH = [...sw].filter(s => s.type === 'H' && s.external);
    const extL = [...sw].filter(s => s.type === 'L' && s.external);
    let ict = null;
    if (extH.length > 0 && extL.length > 0) {
      const H = extH[extH.length - 1];
      const L = extL[extL.length - 1];
      const hi = H.price, lo = L.price;
      const fromTime = Math.min(H.time, L.time);
      const r = hi - lo;
      if (r > 0) {
        const eq = lo + r / 2;
        // CORRECTED OTE: Bullish -> discount zone (lower 62-79% of range from low)
        //              Bearish -> premium zone (upper 62-79% of range from high)
        const ote = trend >= 0 ? { lo: lo + 0.62 * r, hi: lo + 0.79 * r } : { lo: hi - 0.79 * r, hi: hi - 0.62 * r };
        const zone = px > eq ? 'premium' : 'discount';
        ict = { fromTime, high: hi, low: lo, r, eq, ote, zone, inOte: px >= ote.lo && px <= ote.hi, candleTimeH: H.time, candleTimeL: L.time, candleHighH: H.price, candleLowL: L.price };
      }
    }
    // ---- Displacement: ATR-based + body-to-range filter
    const disp = [];
    const atrVal = atr(clean, c.atrPeriod);
    for (let i = c.atrPeriod; i < clean.length; i++) {
      const bdy = body(clean[i]), rng = range(clean[i]);
      const avgBody = (() => { let sum = 0; for (let j = i - c.atrPeriod; j < i; j++) sum += body(clean[j]); return sum / c.atrPeriod; })();
      const isStrongBody = avgBody > 0 && bdy >= c.displacementMult * avgBody;
      const isStrongRange = rng > 0 && bdy / rng >= c.minBodyToRange;
      const isAtrDisp = atrVal > 0 && bdy >= c.atrMult * atrVal;
      if (isStrongBody && isStrongRange && isAtrDisp) {
        disp.push({ type: 'DISP', dir: clean[i].close > clean[i].open ? 1 : -1, idx: i, time: clean[i].time, lo: clean[i].low, hi: clean[i].high, size: bdy / Math.max(avgBody, 1), atr: atrVal, candleTime: clean[i].time, candleBody: bdy, candleRange: rng });
      }
    }

    return { px, trend, swings: sw, events, obs, breakers, fvgs, eqs, bsl, ssl, sweeps, disp, ict };
  }

  const bias = t => (t > 0 ? 'BULLISH' : t < 0 ? 'BEARISH' : 'NEUTRAL');

  // ---- Multi-timeframe signal: requires premium/discount + OTE for valid setup
  function signal(a1h, a15, a5) {
    const px = a5.px, t = a1h.trend;
    const out = { dir: 'WAIT', reasons: [], mtf: { '1h': a1h.trend, '15m': a15.trend, '5m': a5.trend } };
    if (!a1h.ict || !a15.ict) { out.reasons.push('Not enough structure yet'); return out; }
    if (t === 0 || a15.trend !== t || a5.trend !== t) {
      out.reasons.push(`Timeframes not aligned (1h ${bias(a1h.trend)}, 15m ${bias(a15.trend)}, 5m ${bias(a5.trend)})`);
      return out;
    }
    const long = t > 0, ict = a15.ict;
    // HARD REQUIREMENT: price must be in correct premium/discount zone
    if (long ? ict.zone !== 'discount' : ict.zone !== 'premium') {
      out.reasons.push(`Aligned ${long ? 'bullish' : 'bearish'}, but price is in ${ict.zone}; waiting for pullback to ${long ? 'discount' : 'premium'}`);
      return out;
    }
    // HARD REQUIREMENT: price must be in OTE
    if (!ict.inOte) {
      out.reasons.push(`Aligned and in ${ict.zone}, but price outside OTE ${fmt(ict.ote.lo)}-${fmt(ict.ote.hi)}; waiting for retracement`);
      return out;
    }
    const inZ = z => z.active && z.dir === t && px >= z.lo && px <= z.hi;
    const ob = [...a15.obs, ...a5.obs].find(inZ), fvg = [...a15.fvgs, ...a5.fvgs].find(inZ);
    const recentSweep = a5.sweeps.concat(a15.sweeps).find(s => s.dir === t && s.idx >= 0 && s.time >= a5.swings.at(-1).time - 3600 * 3);
    const conf = [];
    conf.push('Price in OTE (62-79%)');
    if (ob) conf.push('Inside active ' + (long ? 'bullish' : 'bearish') + ' order block');
    if (fvg) conf.push('Inside unfilled FVG');
    if (recentSweep) conf.push(recentSweep.label + ' liquidity sweep');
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
    out.reasons = ['1h, 15m and 5m structure aligned ' + (long ? 'bullish' : 'bearish'), `Price in ${ict.zone} of 15m range`, `Price in OTE ${fmt(ict.ote.lo)}-${fmt(ict.ote.hi)}`, ...conf];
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
    const long = t > 0, W = DEFAULT_CFG.sweepLookback;
    // HARD REQUIREMENT: 15m premium/discount zone
    if (a15.ict) {
      const inCorrectZone = long ? a15.ict.zone === 'discount' : a15.ict.zone === 'premium';
      chk('15m premium/discount', inCorrectZone, `15m ${a15.ict.zone}; need ${long ? 'discount' : 'premium'}`);
      if (!inCorrectZone) return fail(`Price in ${a15.ict.zone}; waiting for ${long ? 'discount' : 'premium'}`);
    }
    // HARD REQUIREMENT: 15m OTE
    if (a15.ict && !a15.ict.inOte) {
      chk('15m OTE', false, `Outside OTE ${fmt(a15.ict.ote.lo)}-${fmt(a15.ict.ote.hi)}`);
      return fail('Price outside 15m OTE; waiting for retracement into OTE');
    }
    if (a15.ict) chk('15m OTE', true, `In OTE ${fmt(a15.ict.ote.lo)}-${fmt(a15.ict.ote.hi)}`);
    const sweep = [...a1.sweeps].reverse().find(s => s.dir === t && s.idx >= last - W);
    chk('1m liquidity sweep', sweep, sweep ? sweep.label : 'none in last ' + W + 'm');
    if (!sweep) return fail(`Aligned ${long ? 'bullish' : 'bearish'}; waiting for 1m ${long ? 'sell' : 'buy'}-side liquidity sweep`);
    const wick = long ? d1[sweep.idx].low : d1[sweep.idx].high;
    const invalid = d1.slice(sweep.idx + 1).some(c => long ? c.close < wick : c.close > wick);
    const ev = [...a1.events].reverse().find(e => e.dir === t && e.idx >= sweep.idx && e.idx >= last - W);
    chk('1m BOS/CHoCH', ev && !invalid, ev ? ev.kind : 'none after sweep');
    if (invalid) return fail('Sweep invalidated (closed beyond the sweep extreme)');
    if (!ev) return fail('Sweep seen; waiting for 1m BOS/CHoCH in trade direction');
    const dp = [...a1.disp].reverse().find(x => x.dir === t && x.idx >= ev.idx - 2 && x.idx <= ev.idx);
    chk('Displacement', dp, dp ? dp.size.toFixed(1) + 'x avg body + ATR' : 'none');
    if (!dp) return fail(`${ev.kind} without displacement; skipping weak break`);
    const stillOk = z => !d1.slice(ev.idx + 1).some(c => long ? c.close < z.lo : c.close > z.hi);
    const zones = [...a1.obs.filter(o => o.dir === t && o.evIdx === ev.idx && o.active).map(o => ({ ...o, kind: 'OB' })),
      ...a1.fvgs.filter(g => g.dir === t && g.idx >= ev.idx - 3 && g.idx <= ev.idx + 1 && g.active).map(g => ({ ...g, kind: 'FVG' }))].filter(stillOk);
    // Deduplicate overlapping zones of same type/direction
    const deduped = [];
    for (const z of zones) {
      const dup = deduped.find(d => d.kind === z.kind && d.dir === z.dir && Math.abs(d.lo - z.lo) / z.lo < 0.001 && Math.abs(d.hi - z.hi) / z.hi < 0.001);
      if (!dup) deduped.push(z);
    }
    chk('OB / FVG zone', deduped.length, deduped.map(z => z.kind).join('+') || 'none');
    if (!deduped.length) return fail('No valid 1m order block or FVG to retest');
    const lc = d1[last];
    const touched = deduped.filter(z => lc.low <= z.hi && lc.high >= z.lo);
    const dirCandle = long ? lc.close > lc.open : lc.close < lc.open;
    const okClose = touched.length && dirCandle && last > ev.idx && (long ? lc.close >= Math.min(...touched.map(z => z.lo)) : lc.close <= Math.max(...touched.map(z => z.hi)));
    chk('Retest + confirmation close', okClose, okClose ? 'closed ' + (long ? 'bullish' : 'bearish') + ' in zone' : touched.length ? 'in zone, no confirming close yet' : 'price not in zone');
    if (!okClose) {
      const z = deduped[0];
      return fail(`Waiting for retest of 1m ${z.kind} ${fmt(z.lo)}-${fmt(z.hi)} and a ${long ? 'bullish' : 'bearish'} candle close`);
    }
    const zz = touched[0], buf = px * DEFAULT_CFG.bufPct, minRisk = px * DEFAULT_CFG.minRiskPct, entry = lc.close;
    let sl = long ? Math.min(wick, zz.lo) - buf : Math.max(wick, zz.hi) + buf;
    if (Math.abs(entry - sl) < minRisk) sl = long ? entry - minRisk : entry + minRisk;
    const risk = Math.abs(entry - sl);
    if (risk / px > DEFAULT_CFG.riskMaxPct) return fail('Stop too wide for a scalp (' + (risk / px * 100).toFixed(2) + '%); skipping');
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
  const api = { analyze, signal, scalp, closed, evaluate, swings, bias, fmt, body, upperWick, lowerWick, range, atr, validateOHLC, cleanCandles, DEFAULT_CFG, mergeCfg };
  if (typeof module !== 'undefined') module.exports = api; else root.SMC = api;
})(typeof window !== 'undefined' ? window : globalThis);
