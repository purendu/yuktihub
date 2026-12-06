// Outbound alerts: Telegram Bot API and Web Push (VAPID). Secrets come from env only and are never returned by any API.
const webpush = require('web-push');
const store = require('./store');

const TG_BASE = process.env.TELEGRAM_API_BASE || 'https://api.telegram.org';
const tgConfigured = () => !!(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);

// ---- VAPID keys: env vars win; otherwise generated once and kept in the store.
function vapid() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  if (!store.data.vapid) { store.data.vapid = webpush.generateVAPIDKeys(); store.save(); }
  return store.data.vapid;
}
const subject = () => process.env.VAPID_SUBJECT || (process.env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN : 'mailto:alerts@example.com');
const vapidPublicKey = () => vapid().publicKey;
function wp() { const k = vapid(); webpush.setVapidDetails(subject(), k.publicKey, k.privateKey); return webpush; }

const f = n => Math.round(n).toLocaleString('en-US');
function format(s, test) {
  const L = s.dir === 'LONG';
  return [`${test ? 'TEST - ' : ''}${L ? '🟢 LONG' : '🔴 SHORT'} BTCUSD.P (1m scalp)`,
    `Entry: ${f(s.entry)}`, `SL: ${f(s.sl)}`, `TP1: ${f(s.tps[0])} (1R)`, `TP2: ${f(s.tps[1])} (2R)`, `TP3: ${f(s.tps[2])} (3R)`,
    s.setup ? `Setup: ${s.setup}` : '', `Closed-candle confirmation. Signal only - no order was placed.`].filter(Boolean).join('\n');
}

async function telegram(text) {
  if (!tgConfigured()) throw new Error('Telegram not configured (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID missing)');
  let err;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(`${TG_BASE}/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) return true;
      err = new Error('Telegram: ' + (j.description || 'HTTP ' + r.status));
      if (r.status >= 400 && r.status < 500 && r.status !== 429) break; // permanent error, don't retry
    } catch (e) { err = new Error('Telegram: ' + e.message.replace(process.env.TELEGRAM_BOT_TOKEN, '***')); }
    await new Promise(r => setTimeout(r, 800 * (i + 1)));
  }
  throw err;
}

async function push(payload) {
  const lib = wp(), body = JSON.stringify(payload), subs = [...store.data.subs];
  let sent = 0, failed = 0, lastErr = '';
  await Promise.all(subs.map(async sub => {
    try { await lib.sendNotification(sub, body, { TTL: 120, urgency: 'high' }); sent++; }
    catch (e) {
      failed++; lastErr = e.statusCode ? 'HTTP ' + e.statusCode : e.message;
      if (e.statusCode === 404 || e.statusCode === 410) { store.data.subs = store.data.subs.filter(x => x.endpoint !== sub.endpoint); store.save(); }
    }
  }));
  return { sent, failed, devices: subs.length, error: lastErr };
}

// Send a confirmed signal on every enabled channel. Returns per-channel result for the history record.
async function sendSignal(s) {
  const res = {}, st = store.data.settings;
  const text = format(s);
  if (st.telegramEnabled && tgConfigured()) res.telegram = await telegram(text).then(() => 'sent', e => 'failed: ' + e.message);
  if (st.pushEnabled && store.data.subs.length) {
    const r = await push({ title: `${s.dir} BTCUSD.P @ ${f(s.entry)}`, body: `SL ${f(s.sl)} | TP1 ${f(s.tps[0])} | TP2 ${f(s.tps[1])} | TP3 ${f(s.tps[2])}`, tag: s.key, url: '/' }).catch(e => ({ sent: 0, error: e.message }));
    res.push = r.sent ? `sent to ${r.sent}` : 'failed: ' + (r.error || 'no devices');
  }
  return res;
}
const sampleSignal = () => ({ dir: 'LONG', entry: 44000, sl: 43900, tps: [44100, 44200, 44300], setup: 'test message' });

module.exports = { telegram, push, sendSignal, format, sampleSignal, tgConfigured, vapidPublicKey };
