// BTC SMC Analyzer server: PIN-protected dashboard + APIs, server-side signal scanner, Telegram + Web Push alerts.
// Read-only use of Delta Exchange India PUBLIC data. No trading, no exchange credentials.
const http = require('http'), fs = require('fs'), path = require('path');
const auth = require('./lib/auth'), store = require('./lib/store'), notify = require('./lib/notify'), scanner = require('./lib/scanner');
const PORT = process.env.PORT || 8080;
const DELTA = process.env.DELTA_BASE_URL || 'https://api.india.delta.exchange';
const SYMBOL = 'BTCUSD';
const TF = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600 };
// Configurable candle history per timeframe (more history for higher TFs so SMC has enough swings)
const HISTORY = { '1m': 500, '5m': 1000, '15m': 2000, '1h': 5000 };
const TTL = { '1m': 1500, '5m': 4000, '15m': 10000, '1h': 15000 };
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
const PUBLIC_FILES = new Set(['/login', '/login.js', '/style.css', '/manifest.webmanifest', '/sw.js']);
const SESSION_COOKIE = 'sid';
auth.loadCredential();

// ---------- market data (cached, public)
const cache = {};
async function delta(p) {
  const r = await fetch(DELTA + p, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('Delta HTTP ' + r.status);
  const j = await r.json();
  if (!j.success) throw new Error('Delta error ' + JSON.stringify(j.error || j));
  return j.result;
}
async function candles(tf) {
  const c = cache[tf];
  if (c && Date.now() - c.at < TTL[tf]) return c.data;
  const end = Math.floor(Date.now() / 1000);
  const count = HISTORY[tf] || 500;
  const start = end - TF[tf] * count;
  const rows = await delta(`/v2/history/candles?resolution=${tf}&symbol=${SYMBOL}&start=${start}&end=${end}`);
  // Validate OHLC relationships and deduplicate by time (keep last)
  const byTime = new Map();
  let invalidCount = 0;
  for (const r of rows) {
    const o = +r.open, h = +r.high, l = +r.low, cl = +r.close, v = +r.volume;
    if (!isFinite(o) || !isFinite(h) || !isFinite(l) || !isFinite(cl) || !isFinite(v)) { invalidCount++; continue; }
    if (h < o || h < cl || l > o || l > cl || h < l) { invalidCount++; continue; } // OHLC sanity
    byTime.set(r.time, { time: r.time, open: o, high: h, low: l, close: cl, volume: v });
  }
  const data = [...byTime.values()].sort((a, b) => a.time - b.time);
  if (!data.length) throw new Error('Delta returned no valid candles');
  // Gap detection: expected spacing vs actual
  const expectedSpacing = TF[tf];
  let gaps = 0;
  for (let i = 1; i < data.length; i++) {
    if (data[i].time - data[i - 1].time > expectedSpacing * 1.5) gaps++;
  }
  cache[tf] = { at: Date.now(), data, invalidCount, gaps };
  return data;
}

// ---------- helpers
const isHttps = req => req.socket.encrypted || (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
const clientIp = req => (req.headers['x-real-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket.remoteAddress || '').trim();
function cookies(req) { const o = {}; (req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = p.slice(i + 1).trim(); }); return o; }
function secureHeaders(req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (isHttps(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}
function json(res, code, obj, extra) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra });
  res.end(JSON.stringify(obj));
}
function sessionCookie(req, value, maxAge) {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;
}
function body(req) {
  return new Promise((resolve, reject) => {
    let b = ''; req.on('data', c => { b += c; if (b.length > 20000) { reject(new Error('too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}); } catch { reject(new Error('bad json')); } });
  });
}
function sameOrigin(req) {
  if (req.headers['x-requested-with'] !== 'smc') return false;
  const o = req.headers.origin; if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}
function sendFile(req, res, file, cacheCtl) {
  fs.readFile(file, (e, b) => {
    if (e) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': cacheCtl || 'no-cache' });
    res.end(b);
  });
}
const settingsView = () => ({
  strictMode: true,
  telegram: { configured: notify.tgConfigured(), enabled: store.data.settings.telegramEnabled },
  push: { enabled: store.data.settings.pushEnabled, vapidPublicKey: notify.vapidPublicKey(), devices: store.data.subs.length },
  storage: store.persistent ? 'persistent' : 'ephemeral'
});

// ---------- server
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), p = u.pathname;
  secureHeaders(req, res);
  try {
    if ((req.headers['x-forwarded-proto'] || '') === 'http' && process.env.FORCE_HTTPS !== '0' && p !== '/health') {
      res.writeHead(308, { Location: 'https://' + req.headers.host + req.url }); return res.end();
    }
    if (p === '/health') return json(res, 200, { ok: true });
    if (!auth.configured()) {
      res.writeHead(503, { 'Content-Type': 'text/plain' }); return res.end('Server is not configured: set DASHBOARD_PIN (six digits) or PIN_HASH.');
    }
    const sid = cookies(req)[SESSION_COOKIE], authed = auth.validSession(sid), ip = clientIp(req);

    // ---- public auth endpoints
    if (p === '/api/login' && req.method === 'POST') {
      if (!sameOrigin(req)) return json(res, 403, { error: 'Forbidden' });
      const b = await body(req).catch(() => ({}));
      const r = await auth.login(ip, String(b.pin || ''));
      if (r.status === 200) { if (sid) auth.destroySession(sid); return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, auth.createSession(), auth.SESSION_TTL / 1000) }); }
      if (r.status === 429) return json(res, 429, { error: 'Too many attempts. Locked temporarily.', retryAfter: r.retryAfter }, { 'Retry-After': r.retryAfter });
      return json(res, r.status, { error: r.error || 'Incorrect PIN', attemptsLeft: r.attemptsLeft });
    }
    if (p === '/api/logout' && req.method === 'POST') {
      if (!sameOrigin(req)) return json(res, 403, { error: 'Forbidden' });
      if (sid) auth.destroySession(sid);
      return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
    }
    if (p === '/api/session') return json(res, 200, { authenticated: authed });

    // ---- public static (no secrets)
    if (p === '/login') return sendFile(req, res, path.join(__dirname, 'public/login.html'));
    if (PUBLIC_FILES.has(p) || p.startsWith('/icons/')) {
      const f = path.join(__dirname, 'public', path.normalize(p));
      if (!f.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403); return res.end(); }
      return sendFile(req, res, f, p === '/sw.js' ? 'no-cache' : 'public, max-age=3600');
    }

    // ---- everything below needs a valid session
    if (!authed) {
      if (p.startsWith('/api/')) return json(res, 401, { error: 'Authentication required' });
      res.writeHead(302, { Location: '/login' }); return res.end();
    }
    if (p.startsWith('/api/')) {
      if (!auth.rateOk('api:' + sid, 240)) return json(res, 429, { error: 'Rate limit' });
      if (req.method !== 'GET' && !sameOrigin(req)) return json(res, 403, { error: 'Forbidden' });

      if (p === '/api/candles') {
        const tf = u.searchParams.get('tf');
        if (!TF[tf]) return json(res, 400, { error: 'tf must be 1m, 5m, 15m or 1h' });
        return json(res, 200, { symbol: SYMBOL, tvSymbol: 'BTCUSD.P', tf, source: 'Delta Exchange India', now: Math.floor(Date.now() / 1000), candles: await candles(tf) });
      }
      if (p === '/api/signals') return json(res, 200, { history: store.data.history, current: scanner.getStatus().signal, scanner: { lastScan: scanner.getStatus().lastScan, error: scanner.getStatus().error } });
      if (p === '/api/settings' && req.method === 'GET') return json(res, 200, settingsView());
      if (p === '/api/settings' && req.method === 'POST') {
        const b = await body(req);
        if (typeof b.telegramEnabled === 'boolean') store.data.settings.telegramEnabled = b.telegramEnabled;
        if (typeof b.pushEnabled === 'boolean') store.data.settings.pushEnabled = b.pushEnabled;
        store.save(); return json(res, 200, settingsView());
      }
      if (p === '/api/push/subscribe' && req.method === 'POST') {
        const s = (await body(req)).subscription;
        if (!s || typeof s.endpoint !== 'string' || !/^https?:\/\//.test(s.endpoint) || !s.keys?.p256dh || !s.keys?.auth) return json(res, 400, { error: 'Invalid subscription' });
        store.data.subs = store.data.subs.filter(x => x.endpoint !== s.endpoint).concat({ endpoint: s.endpoint, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } }).slice(-20);
        store.save(); return json(res, 200, settingsView());
      }
      if (p === '/api/push/unsubscribe' && req.method === 'POST') {
        const e = (await body(req)).endpoint; store.data.subs = store.data.subs.filter(x => x.endpoint !== e); store.save(); return json(res, 200, settingsView());
      }
      if (p === '/api/push/test' && req.method === 'POST') {
        if (!auth.rateOk('test:push', 6)) return json(res, 429, { error: 'Too many tests' });
        if (!store.data.subs.length) return json(res, 400, { error: 'No device subscribed. Enable notifications on this device first.' });
        const r = await notify.push({ title: 'TEST - BTC SMC Analyzer', body: 'Push notifications work. Real alerts only fire on confirmed LONG/SHORT.', tag: 'test-' + Date.now(), url: '/' });
        return json(res, r.sent ? 200 : 502, r.sent ? { ok: true, sent: r.sent } : { error: 'Push delivery failed' + (r.error ? ' (' + r.error + ')' : '') });
      }
      if (p === '/api/telegram/test' && req.method === 'POST') {
        if (!auth.rateOk('test:tg', 6)) return json(res, 429, { error: 'Too many tests' });
        try { await notify.telegram(notify.format(notify.sampleSignal(), true)); return json(res, 200, { ok: true }); }
        catch (e) { return json(res, 502, { error: e.message }); }
      }
      return json(res, 404, { error: 'Not found' });
    }

    // ---- private dashboard files
    const f = p === '/' ? '/index.html' : p;
    const file = f === '/vendor/lwc.js'
      ? path.join(__dirname, 'node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js')
      : path.join(__dirname, 'public', path.normalize(f));
    if (!file.startsWith(__dirname) || file.includes(path.join(__dirname, 'public', 'login'))) { res.writeHead(403); return res.end(); }
    return sendFile(req, res, file);
  } catch (e) {
    console.error('request error', p, e.message);
    if (!res.headersSent) json(res, p === '/api/candles' ? 502 : 500, { error: e.message === 'bad json' || e.message === 'too large' ? e.message : 'Server error' });
  }
}).listen(PORT, '0.0.0.0', () => {
  console.log('listening on', PORT, '| pin configured:', auth.configured(), '| telegram:', notify.tgConfigured(), '| storage:', store.persistent ? 'persistent' : 'ephemeral');
  notify.vapidPublicKey();
  scanner.start(candles);
});
