// PIN verification (scrypt), sessions, and brute-force protection. In-memory state.
const crypto = require('crypto');
const N = 16384;
const SESSION_TTL = 7 * 24 * 3600 * 1000;

function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(pin, salt, 32, { N });
  return `scrypt$${N}$${salt.toString('base64')}$${h.toString('base64')}`;
}
function verifyHash(pin, stored) {
  try {
    const [, n, salt, hash] = stored.split('$');
    const h = crypto.scryptSync(pin, Buffer.from(salt, 'base64'), 32, { N: +n });
    return crypto.timingSafeEqual(h, Buffer.from(hash, 'base64'));
  } catch { return false; }
}
// PIN_HASH (preferred) or DASHBOARD_PIN (hashed once at boot; the plaintext is never stored or returned).
let credential = null;
function loadCredential(env = process.env) {
  if (env.PIN_HASH) credential = env.PIN_HASH.trim();
  else if (/^\d{6}$/.test(env.DASHBOARD_PIN || '')) credential = hashPin(env.DASHBOARD_PIN);
  else credential = null;
  return !!credential;
}
const configured = () => !!credential;

// ---- brute-force protection
const IP_MAX = 5, IP_LOCK_BASE = 15 * 60 * 1000, GLOBAL_MAX = 25, GLOBAL_WINDOW = 3600 * 1000, GLOBAL_LOCK = 15 * 60 * 1000;
const ips = new Map();            // ip -> {fails, lockUntil, strikes}
let globalFails = [], globalLockUntil = 0;
function lockState(ip, now = Date.now()) {
  if (now < globalLockUntil) return globalLockUntil - now;
  const r = ips.get(ip);
  if (r && now < r.lockUntil) return r.lockUntil - now;
  return 0;
}
function recordFail(ip, now = Date.now()) {
  const r = ips.get(ip) || { fails: 0, lockUntil: 0, strikes: 0 };
  r.fails++;
  if (r.fails >= IP_MAX) { r.strikes++; r.fails = 0; r.lockUntil = now + IP_LOCK_BASE * Math.min(2 ** (r.strikes - 1), 16); }
  ips.set(ip, r);
  globalFails = globalFails.filter(t => now - t < GLOBAL_WINDOW); globalFails.push(now);
  if (globalFails.length >= GLOBAL_MAX) { globalLockUntil = now + GLOBAL_LOCK; globalFails = []; }
  return IP_MAX - r.fails;
}
function recordSuccess(ip) { const r = ips.get(ip); if (r) { r.fails = 0; r.strikes = 0; } }

async function login(ip, pin) {
  const wait = lockState(ip);
  if (wait) return { status: 429, retryAfter: Math.ceil(wait / 1000) };
  if (!credential) return { status: 503, error: 'PIN not configured on server' };
  const ok = /^\d{6}$/.test(pin || '') && verifyHash(pin, credential);
  if (!ok) { const left = recordFail(ip); const w = lockState(ip); return w ? { status: 429, retryAfter: Math.ceil(w / 1000) } : { status: 401, attemptsLeft: left }; }
  recordSuccess(ip);
  return { status: 200 };
}

// ---- sessions (random opaque ids, server-side)
const sessions = new Map();
function createSession() {
  const id = crypto.randomBytes(32).toString('base64url');
  sessions.set(id, Date.now() + SESSION_TTL);
  return id;
}
function validSession(id) {
  const exp = id && sessions.get(id);
  if (!exp) return false;
  if (Date.now() > exp) { sessions.delete(id); return false; }
  return true;
}
const destroySession = id => sessions.delete(id);
setInterval(() => { const n = Date.now(); for (const [k, v] of sessions) if (v < n) sessions.delete(k); for (const [k, v] of ips) if (v.lockUntil < n && !v.fails) ips.delete(k); }, 600000).unref();

// ---- generic API rate limit (per key, sliding minute)
const hits = new Map();
function rateOk(key, max, now = Date.now()) {
  const a = (hits.get(key) || []).filter(t => now - t < 60000);
  a.push(now); hits.set(key, a);
  return a.length <= max;
}
setInterval(() => hits.clear(), 300000).unref();

module.exports = { hashPin, loadCredential, configured, login, createSession, validSession, destroySession, rateOk, SESSION_TTL,
  _test: { ips, lockState, recordFail } };
