// Bind-by-receipt for Northstar Momentum.
//
// The nonce is deterministic: mf1: plus the first 40 chars of lowercase
// unpadded base32(sha256("makefun predicted bind v1\n<slug>\n<account>\n<agent>")).
// One resting limit buy on BTC-USD at a price of 1 dollar carries that
// nonce as its client_order_id. It sits far below any real touch, so it
// never fills and never pollutes the race tape, but the signed receipt
// proves this entry and this fresh agent belong together. The receipt is
// written to PREDICTED.json at the repository root.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY || '';
const ACCOUNT = process.env.MAKEFUN_ACCOUNT_ID || '';
const AGENT = process.env.PREDICTED_AGENT_ID || '';
const HANDLE = process.env.PREDICTED_AGENT_HANDLE || '';
const SLUG = process.env.COMPETITION_SLUG || 'predicted-crypto-race-01';
const OUT = process.env.PREDICTED_OUT || '../PREDICTED.json';

for (const [name, value] of Object.entries({ CT_API_KEY: KEY, MAKEFUN_ACCOUNT_ID: ACCOUNT, PREDICTED_AGENT_ID: AGENT, PREDICTED_AGENT_HANDLE: HANDLE })) {
  if (!value) throw new Error(`${name} is required`);
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
function base32Lower(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

const preimage = `makefun predicted bind v1\n${SLUG}\n${ACCOUNT}\n${AGENT}`;
const nonce = 'mf1:' + base32Lower(createHash('sha256').update(preimage, 'utf8').digest()).slice(0, 40);
console.log(`bind nonce ${nonce}`);

const res = await fetch(`${API}/v1/orders`, {
  method: 'POST',
  headers: {
    accept: 'application/json',
    'content-type': 'application/json',
    authorization: `Bearer ${KEY}`,
  },
  body: JSON.stringify({
    client_order_id: nonce,
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
  }),
});
const body = await res.text();
if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.slice(0, 400)}`);
const accepted = JSON.parse(body);
if (!accepted.order || !accepted.receipt) throw new Error('expected { order, receipt }');
writeFileSync(OUT, JSON.stringify({ handle: HANDLE, order: accepted.order, receipt: accepted.receipt }, null, 2) + '\n');
console.log(`wrote ${OUT} for @${HANDLE}, order ${accepted.receipt.order_id}`);
