const f = document.getElementById('f'), pin = document.getElementById('pin'), msg = document.getElementById('msg'), go = document.getElementById('go');
let timer;
function lock(sec) {
  clearInterval(timer); go.disabled = true; pin.disabled = true;
  const end = Date.now() + sec * 1000;
  const tick = () => { const left = Math.ceil((end - Date.now()) / 1000);
    if (left <= 0) { clearInterval(timer); msg.textContent = ''; go.disabled = false; pin.disabled = false; pin.focus(); return; }
    msg.textContent = `Too many attempts. Try again in ${Math.floor(left / 60)}m ${left % 60}s.`; };
  tick(); timer = setInterval(tick, 1000);
}
pin.addEventListener('input', () => { pin.value = pin.value.replace(/\D/g, '').slice(0, 6); if (pin.value.length === 6) f.requestSubmit(); });
f.addEventListener('submit', async e => {
  e.preventDefault(); if (!/^\d{6}$/.test(pin.value)) { msg.textContent = 'PIN must be 6 digits'; return; }
  go.disabled = true; msg.textContent = '';
  try {
    const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'smc' }, body: JSON.stringify({ pin: pin.value }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok) { location.replace('/'); return; }
    pin.value = '';
    if (r.status === 429) return lock(j.retryAfter || 900);
    msg.textContent = (j.error || 'Login failed') + (j.attemptsLeft != null ? ` (${j.attemptsLeft} attempts left)` : '');
  } catch { msg.textContent = 'Network error'; }
  go.disabled = false; pin.focus();
});
