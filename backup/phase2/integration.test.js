// End-to-end test against a spawned server with MOCK Delta, Telegram and Web Push services.
// Verifies: PIN login/lockout/cookies/protected APIs, Telegram delivery + dedupe, Web Push (VAPID + encrypted payload).
const http = require('http'), https = require('https'), { execSync } = require('child_process'), crypto = require('crypto'), { spawn } = require('child_process'), assert = require('assert'), os = require('os'), fs = require('fs'), path = require('path');
const SMC = require('../public/smc.js');
const PIN = '123456', TOKEN = 'test-token-123';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const listen = h => new Promise(r => { const s = http.createServer(h).listen(0, '127.0.0.1', () => r(s)); });

// ---- synthetic market (same 1m bullish setup as smc.test.js), times anchored to the real clock
function setup1m() {
  const d = []; const K = x => 100 + (x - 100) * 0.25; let i = 0;
  const add = (o, c, h, l) => d.push({ open: K(o), close: K(c), high: K(h ?? Math.max(o, c) + 0.05), low: K(l ?? Math.min(o, c) - 0.05) });
  for (let n = 0; n < 40; n++) { const up = n % 2 === 0, o = 100 + (n % 7 - 3) * 0.1; add(o, o + (up ? 0.08 : -0.08)); }
  add(100, 99.7); add(99.7, 99.4); add(99.4, 99.2); add(99.2, 99.05, 99.25, 99.0); add(99.05, 99.3, 99.32, 99.2); add(99.3, 99.5); add(99.5, 99.6); add(99.6, 99.55); add(99.55, 99.65);
  add(99.6, 99.3); add(99.3, 99.1); add(99.1, 99.2, 99.25, 98.8);
  add(99.2, 99.9, 99.92, 99.19); add(99.9, 100.6, 100.62, 99.95); add(100.6, 100.5); add(100.5, 100.55);
  add(100.5, 99.9, 100.5, 99.85); add(99.9, 100.1, 100.12, 99.85);
  return d;
}
function uptrend(n) { // zig-zag rising but staying under the 1m entry (~100.04) so no opposing swing is near
  const d = []; let p = 80;
  for (let i = 0; i < n; i++) { const leg = Math.floor(i / 6), phase = i % 6, base = 80 + leg * 0.9; const pr = phase < 4 ? base + phase * 0.5 : base + 2 - (phase - 3) * 0.6; d.push({ open: pr, close: pr + 0.05, high: pr + 0.15, low: pr - 0.15 }); }
  return d;
}
let armed = false; // the confirmed setup only appears once the test arms it
const SEC = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600 };
function mockCandles(tf) {
  const now = Math.floor(Date.now() / 1000), lastClosed = Math.floor(now / SEC[tf]) * SEC[tf] - SEC[tf];
  let base = tf === '1m' ? (armed ? setup1m() : setup1m().slice(0, 40)) : uptrend(120);
  const out = base.map((c, i) => ({ ...c, volume: 1, time: lastClosed - (base.length - 1 - i) * SEC[tf] }));
  out.push({ time: lastClosed + SEC[tf], open: 90, close: 91, high: 92, low: 89, volume: 1 }); // forming candle must be ignored
  return out.reverse();
}

(async () => {
  while (new Date().getSeconds() > 45) await sleep(1000); // avoid minute rollover mid-test
  const tgMsgs = [], pushReqs = [];
  const delta = await listen((req, res) => { const u = new URL(req.url, 'http://x'); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ success: true, result: mockCandles(u.searchParams.get('resolution')) })); });
  const tg = await listen((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { tgMsgs.push({ url: req.url, body: JSON.parse(b) }); res.setHeader('Content-Type', 'application/json'); res.end('{"ok":true,"result":{}}'); }); });
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys(); const authSecret = crypto.randomBytes(16);
  const cdir = fs.mkdtempSync(path.join(os.tmpdir(), 'cert-'));
  execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout ${cdir}/k.pem -out ${cdir}/c.pem -days 1 -subj /CN=127.0.0.1 2>/dev/null`);
  const pushSvc = await new Promise(rs => { const s = https.createServer({ key: fs.readFileSync(cdir + '/k.pem'), cert: fs.readFileSync(cdir + '/c.pem') }, pushHandler).listen(0, '127.0.0.1', () => rs(s)); });
  function pushHandler(req, res) { const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => { pushReqs.push({ headers: req.headers, body: Buffer.concat(chunks) }); res.statusCode = 201; res.end(); }); }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smc-'));
  const PORT = 18000 + Math.floor(Math.random() * 1000), B = `http://127.0.0.1:${PORT}`;
  const srv = spawn('node', ['server.js'], { env: { ...process.env, PORT, DASHBOARD_PIN: PIN, DELTA_BASE_URL: `http://127.0.0.1:${delta.address().port}`, TELEGRAM_API_BASE: `http://127.0.0.1:${tg.address().port}`, TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: '42', DATA_DIR: dir, NODE_TLS_REJECT_UNAUTHORIZED: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
  try {
    for (let i = 0; i < 30 && !(await fetch(B + '/health').then(r => r.ok, () => false)); i++) await sleep(200);
    const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'smc' };
    const post = (p, b, h = {}) => fetch(B + p, { method: 'POST', headers: { ...H, ...h }, body: JSON.stringify(b) });

    // ---------- AUTH
    assert.strictEqual((await fetch(B + '/api/signals')).status, 401, 'signals API must require auth');
    assert.strictEqual((await fetch(B + '/api/candles?tf=1m')).status, 401);
    assert.strictEqual((await fetch(B + '/api/settings')).status, 401);
    const root = await fetch(B + '/', { redirect: 'manual' }); assert.strictEqual(root.status, 302); assert.strictEqual(root.headers.get('location'), '/login');
    assert.strictEqual((await fetch(B + '/app.js', { redirect: 'manual' })).status, 302);
    assert.strictEqual((await post('/api/push/test', {})).status, 401);
    assert.strictEqual((await fetch(B + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: PIN }) })).status, 403, 'CSRF header required');
    for (const f of ['/login', '/login.js', '/style.css', '/manifest.webmanifest', '/sw.js']) { const t = await (await fetch(B + f)).text(); assert(!t.includes(PIN) && !t.includes(TOKEN), f + ' leaks secret'); }
    const IPA = { 'x-real-ip': '10.0.0.1' }, IPB = { 'x-real-ip': '10.0.0.2' };
    let r = await post('/api/login', { pin: '000000' }, IPA); let j = await r.json();
    assert.strictEqual(r.status, 401); assert.strictEqual(j.attemptsLeft, 4); assert(!JSON.stringify(j).includes(PIN));
    assert.strictEqual((await post('/api/login', { pin: '12345' }, IPA)).status, 401, 'short pin rejected');
    for (let i = 0; i < 2; i++) await post('/api/login', { pin: '111111' }, IPA);
    r = await post('/api/login', { pin: '222222' }, IPA); assert.strictEqual(r.status, 429, 'lockout after 5 wrong attempts'); assert(+r.headers.get('retry-after') > 800);
    r = await post('/api/login', { pin: PIN }, IPA); assert.strictEqual(r.status, 429, 'correct PIN rejected during lockout');
    r = await post('/api/login', { pin: PIN }, { ...IPB, 'x-forwarded-proto': 'https' }); assert.strictEqual(r.status, 200);
    const sc = r.headers.get('set-cookie'); assert(/HttpOnly/.test(sc) && /SameSite=Strict/.test(sc) && /Secure/.test(sc), 'cookie flags: ' + sc);
    const C = { Cookie: sc.split(';')[0] };
    const ses = await (await fetch(B + '/api/session', { headers: C })).json(); assert.strictEqual(ses.authenticated, true);
    r = await fetch(B + '/', { headers: C }); assert.strictEqual(r.status, 200); assert((await r.text()).includes('BTC SMC'));
    r = await fetch(B + '/api/settings', { headers: C }); j = await r.json(); assert.strictEqual(r.status, 200);
    assert(!JSON.stringify(j).includes(TOKEN) && !JSON.stringify(j).includes(PIN), 'settings leak'); assert(j.telegram.configured && j.push.vapidPublicKey);
    assert.strictEqual((await fetch(B + '/api/candles?tf=1m', { headers: C })).status, 200);
    assert.strictEqual((await fetch(B + '/', { headers: { 'x-forwarded-proto': 'http' }, redirect: 'manual' })).status, 308, 'http -> https redirect');
    console.log('AUTH ok: 401s, CSRF, lockout, cookie flags, http->https');

    // ---------- Telegram: manual test + scanner alert + dedupe
    r = await post('/api/telegram/test', {}, C); assert.strictEqual(r.status, 200);
    const t0 = tgMsgs.find(m => /TEST/.test(m.body.text)); assert(t0, 'test message not delivered'); assert.strictEqual(t0.url, `/bot${TOKEN}/sendMessage`); assert.strictEqual(t0.body.chat_id, '42'); assert(/TEST/.test(t0.body.text));
    console.log('Telegram test ok');

    // ---------- Web Push: subscribe + test (payload decrypted)
    const sub = { endpoint: `https://127.0.0.1:${pushSvc.address().port}/push/dev1`, keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: authSecret.toString('base64url') } };
    assert.strictEqual((await post('/api/push/subscribe', { subscription: { endpoint: 'x' } }, C)).status, 400);
    assert.strictEqual((await post('/api/push/subscribe', { subscription: sub }, C)).status, 200);
    r = await post('/api/push/test', {}, C); assert.strictEqual(r.status, 200, 'push test: ' + (await r.clone().text()));
    const decrypt = pr => { // RFC 8291 aes128gcm
      const b = pr.body, salt = b.subarray(0, 16), idlen = b[20], asPub = b.subarray(21, 21 + idlen), ct = b.subarray(21 + idlen);
      const ecdhSecret = ecdh.computeSecret(asPub), uaPub = ecdh.getPublicKey();
      const hkdf = (s, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, len));
      const ikm = hkdf(authSecret, ecdhSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]), 32);
      const cek = hkdf(salt, ikm, Buffer.from('Content-Encoding: aes128gcm\0'), 16), nonce = hkdf(salt, ikm, Buffer.from('Content-Encoding: nonce\0'), 12);
      const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce); d.setAuthTag(ct.subarray(ct.length - 16));
      const pt = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
      return JSON.parse(pt.subarray(0, pt.lastIndexOf(2)).toString());
    };
    const p0 = pushReqs.find(x => /TEST/.test(decrypt(x).title)) || pushReqs[0]; assert(/^vapid t=.+, k=.+/.test(p0.headers.authorization), 'VAPID auth header: ' + p0.headers.authorization);
    assert.strictEqual(p0.headers['content-encoding'], 'aes128gcm');
    assert(/TEST/.test(decrypt(p0).title)); console.log('Web Push test ok (VAPID header + decrypted payload)');

    // ---------- Scanner: confirmed signal -> exactly one Telegram + one push, then no duplicates
    armed = true;
    for (let i = 0; i < 20 && !tgMsgs.some(m => /LONG/.test(m.body.text) && !/TEST/.test(m.body.text)); i++) await sleep(500);
    await sleep(7000); // two more scan cycles: must not re-alert
    const sigTg = tgMsgs.filter(m => !/TEST/.test(m.body.text)), sigPush = pushReqs.filter(x => !/TEST/.test(decrypt(x).title));
    assert.strictEqual(sigTg.length, 1, 'exactly one Telegram signal alert, got ' + sigTg.length + '\n' + log);
    const txt = sigTg[0].body.text; assert(/LONG/.test(txt) && /Entry:/.test(txt) && /SL:/.test(txt) && /TP1:/.test(txt) && /TP2:/.test(txt) && /TP3:/.test(txt), txt);
    assert.strictEqual(sigPush.length, 1, 'exactly one push for the signal'); const pl = decrypt(sigPush[0]); assert(/^LONG BTCUSD/.test(pl.title), pl.title);
    const hist = await (await fetch(B + '/api/signals', { headers: C })).json();
    assert.strictEqual(hist.history.length, 1); assert(hist.history[0].alerts.telegram === 'sent' && /^sent/.test(hist.history[0].alerts.push));
    assert(hist.history[0].tps.length === 3 && hist.history[0].sl < hist.history[0].entry);
    console.log('Signal alert ok:\n' + txt);

    // ---------- disable switches stop alerts channel (tested via settings API) and logout invalidates session
    r = await post('/api/settings', { telegramEnabled: false, pushEnabled: false }, C); j = await r.json(); assert(!j.telegram.enabled && !j.push.enabled);
    await post('/api/logout', {}, C);
    assert.strictEqual((await fetch(B + '/api/signals', { headers: C })).status, 401, 'session must die on logout');
    console.log('Logout ok\nALL PASSED');
  } finally { srv.kill(); delta.close(); tg.close(); pushSvc.close(); }
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
