// Tiny JSON persistence for settings, signal history, push subscriptions and VAPID keys.
// Set DATA_DIR to a mounted Railway volume to survive redeploys.
const fs = require('fs'), path = require('path');
const DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'store.json');
let data = { settings: { pushEnabled: true, telegramEnabled: true }, history: [], subs: [], vapid: null };
try { data = { ...data, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch {}
let t = null;
function save() {
  clearTimeout(t);
  t = setTimeout(() => {
    try { fs.mkdirSync(DIR, { recursive: true, mode: 0o700 }); fs.writeFileSync(FILE + '.tmp', JSON.stringify(data), { mode: 0o600 }); fs.renameSync(FILE + '.tmp', FILE); }
    catch (e) { console.error('store save failed:', e.message); }
  }, 200);
}
module.exports = { data, save, persistent: !!process.env.DATA_DIR };
