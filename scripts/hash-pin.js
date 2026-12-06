// Usage: node scripts/hash-pin.js 123456   -> prints a PIN_HASH value for Railway variables
const { hashPin } = require('../lib/auth');
const pin = process.argv[2];
if (!/^\d{6}$/.test(pin || '')) { console.error('Provide a six-digit PIN'); process.exit(1); }
console.log(hashPin(pin));
