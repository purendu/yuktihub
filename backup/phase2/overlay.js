// Canvas overlay drawing SMC zones/lines/markers on top of a lightweight-charts chart.
// Prices and times map through the chart's own scales, so shapes track pan/zoom exactly.
const Overlay = (() => {
  let chart, series, cv, ctx, scene = null, candles = new Map(), lastSig = '', dbg = [];
  const FONT = '600 10px system-ui,sans-serif';
  const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`; };

  function init(c, s, canvas) { chart = c; series = s; cv = canvas; ctx = cv.getContext('2d'); requestAnimationFrame(loop); }
  function setScene(sc, data) { scene = sc; candles = new Map(data.map(x => [x.time, x])); lastSig = ''; }
  function size() {
    const box = cv.parentElement, w = box.clientWidth, h = box.clientHeight;
    let pw = w - 60, ph = h - 26;
    try { pw = w - chart.priceScale('right').width(); ph = h - chart.timeScale().height(); } catch {}
    return { w, h, pw, ph };
  }
  function loop() {
    requestAnimationFrame(loop);
    if (!scene) return;
    const z = size(), lr = chart.timeScale().getVisibleLogicalRange();
    const sig = [z.w, z.h, z.pw, z.ph, lr && lr.from.toFixed(2), lr && lr.to.toFixed(2), series.priceToCoordinate(1000), series.priceToCoordinate(100000)].join('|');
    if (sig !== lastSig) { lastSig = sig; draw(z); }
  }
  function draw(z) {
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(z.w * dpr) || cv.height !== Math.round(z.h * dpr)) { cv.width = Math.round(z.w * dpr); cv.height = Math.round(z.h * dpr); cv.style.width = z.w + 'px'; cv.style.height = z.h + 'px'; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, z.w, z.h);
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, z.pw, z.ph); ctx.clip();
    const ts = chart.timeScale(), X = t => { const x = ts.timeToCoordinate(t); return x == null ? null : x; }, Y = p => series.priceToCoordinate(p);
    const boxes = [], labels = []; dbg = [];
    ctx.font = FONT; ctx.textBaseline = 'middle';
    const label = (text, color, ax, ay, align, fill) => labels.push({ text, color, ax, ay, align, fill });

    // zones (rectangles extend from formation to the right edge)
    (scene.zones || []).forEach(zn => {
      const y1 = Y(zn.hi), y2 = Y(zn.lo); if (y1 == null || y2 == null) return;
      const top = Math.min(y1, y2), hgt = Math.max(2, Math.abs(y2 - y1));
      if (top + hgt < 0 || top > z.ph) return;
      let x1 = X(zn.fromTime); if (x1 == null) x1 = 0; x1 = Math.max(0, x1);
      ctx.fillStyle = rgba(zn.color, zn.alpha ?? 0.16); ctx.fillRect(x1, top, z.pw - x1, hgt);
      ctx.strokeStyle = rgba(zn.color, 0.65); ctx.lineWidth = 1; ctx.setLineDash(zn.dash ? [4, 3] : []);
      ctx.strokeRect(x1 + 0.5, top + 0.5, z.pw - x1 - 1, hgt - 1); ctx.setLineDash([]);
      dbg.push({ kind: zn.kind, lo: zn.lo, hi: zn.hi, y1: top, y2: top + hgt, x1 });
      if (zn.label) label(zn.label, zn.color, z.pw - 4, hgt >= 14 ? top + hgt / 2 : top - 7, 'right');
    });
    // horizontal lines (EQH/EQL, equilibrium)
    (scene.lines || []).forEach(l => {
      const y = Y(l.price); if (y == null || y < 0 || y > z.ph) return;
      let x1 = X(l.fromTime); if (x1 == null) x1 = 0; x1 = Math.max(0, x1);
      ctx.strokeStyle = rgba(l.color, l.alpha ?? 0.9); ctx.lineWidth = 1; ctx.setLineDash(l.dash || []);
      ctx.beginPath(); ctx.moveTo(x1, Math.round(y) + 0.5); ctx.lineTo(z.pw, Math.round(y) + 0.5); ctx.stroke(); ctx.setLineDash([]);
      dbg.push({ kind: l.kind, lo: l.price, hi: l.price, y1: y, y2: y, x1 });
      if (l.label) label(l.label, l.color, z.pw - 4, y - 7, 'right');
    });
    // structure links (BOS solid / CHoCH dashed + heavier + filled label)
    const late = [];
    (scene.links || []).forEach(k => {
      const y = Y(k.price), x1 = X(k.fromTime), x2 = X(k.toTime); if (y == null || x1 == null || x2 == null) return;
      if (y < 0 || y > z.ph || x2 < 0 || x1 > z.pw) return;
      ctx.strokeStyle = k.color; ctx.lineWidth = k.kind === 'CHoCH' ? 1.5 : 1; ctx.setLineDash(k.kind === 'CHoCH' ? [5, 3] : []);
      ctx.beginPath(); ctx.moveTo(Math.max(0, x1), y); ctx.lineTo(x2, y); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = k.color; ctx.beginPath(); ctx.arc(x2, y, 2, 0, 7); ctx.fill();
      dbg.push({ kind: k.kind, lo: k.price, hi: k.price, y1: y, y2: y, x1 });
      late.push({ text: k.kind, color: k.color, ax: (Math.max(0, x1) + x2) / 2, ay: y + (k.dir > 0 ? -8 : 8), align: 'center', fill: k.kind === 'CHoCH' });
    });
    // sweeps: yellow dot at the wick that took the liquidity + dotted level line
    (scene.sweeps || []).forEach(s => {
      const c = candles.get(s.time), x = X(s.time), y = Y(s.dir < 0 ? (c ? c.high : s.price) : (c ? c.low : s.price)), yl = Y(s.price), x0 = X(s.fromTime);
      if (x == null || y == null || yl == null || y < 0 || y > z.ph) return;
      ctx.strokeStyle = rgba('#f2cc0c', 0.7); ctx.lineWidth = 1; ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(Math.max(0, x0 == null ? x - 20 : x0), yl); ctx.lineTo(x, yl); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = '#f2cc0c'; ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 7); ctx.fill();
      dbg.push({ kind: 'SWEEP', lo: s.price, hi: s.price, y1: yl, y2: yl, x1: x });
      late.push({ text: 'SWEEP', color: '#f2cc0c', ax: x, ay: y + (s.dir < 0 ? -10 : 10), align: 'center' });
    });
    // displacement markers
    (scene.disp || []).forEach(m => {
      const c = candles.get(m.time), x = X(m.time); if (!c || x == null) return;
      const y = Y(m.dir > 0 ? c.low : c.high); if (y == null || y < 0 || y > z.ph) return;
      const o = m.dir > 0 ? 7 : -7; ctx.fillStyle = '#58a6ff'; ctx.beginPath();
      ctx.moveTo(x, y + o - 4 * Math.sign(o)); ctx.lineTo(x - 3.5, y + o + 3 * Math.sign(o)); ctx.lineTo(x + 3.5, y + o + 3 * Math.sign(o)); ctx.closePath(); ctx.fill();
      dbg.push({ kind: 'DISP', lo: c.low, hi: c.high, y1: y, y2: y, x1: x });
    });
    // labels: zones first (right edge), then structure; nudge vertically, drop when no free slot
    const place = L => {
      const w = ctx.measureText(L.text).width + 8, h = 13;
      const x = L.align === 'right' ? L.ax - w : L.align === 'center' ? L.ax - w / 2 : L.ax;
      for (const dy of [0, -14, 14, -28, 28, -42, 42]) {
        const b = { x: Math.max(1, Math.min(x, z.pw - w - 1)), y: L.ay - h / 2 + dy, w, h };
        if (b.y < 0 || b.y + h > z.ph) continue;
        if (boxes.some(o => b.x < o.x + o.w && b.x + b.w > o.x && b.y < o.y + o.h && b.y + b.h > o.y)) continue;
        boxes.push(b);
        ctx.fillStyle = L.fill ? L.color : 'rgba(13,17,23,.78)'; ctx.fillRect(b.x, b.y, b.w, b.h);
        ctx.fillStyle = L.fill ? '#0d1117' : L.color; ctx.textAlign = 'left'; ctx.fillText(L.text, b.x + 4, b.y + h / 2 + 0.5);
        return;
      }
    };
    labels.concat(late).forEach(place);
    ctx.restore();
  }
  return { init, setScene, debug: () => dbg, redraw: () => { lastSig = ''; } };
})();
