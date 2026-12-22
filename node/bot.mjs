// Northstar Momentum: live paper-trading bot for predicted-crypto-race-01.
//
// Idea, in one paragraph: the score is annualized MPPM with gamma 10 over
// two 12-hour splits, so a steady gain in both splits beats a coin flip,
// but the prize bands pay almost everything to the top places, so a timid
// position cannot place. The bot therefore concentrates in the strongest
// liquid crypto momentum names, sizes total exposure by how strong the
// tape is, builds the position in tranches instead of one print, trims
// when a name rolls over, and protects a good first split by trading the
// second split smaller. Spot only, long only, no leverage: liquidation is
// scored at the all-loss floor, so leverage is never worth it here.
//
// Prices come from Coinbase Exchange public candles because predicted.gg
// deliberately serves no quotes. Orders go to predicted.gg paper markets
// with client_order_id mf1.<commit8>.<n> for repo-to-tape attribution.
// The API key is read from the environment and is never written to disk
// by this program or committed to the repository.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY || '';
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const STATE_PATH = process.env.BOT_STATE || './bot-state.json';
const TICK_SEC = Math.max(60, Number(process.env.TICK_SEC || 900));
const ONCE = process.env.ONCE === '1';
const DRY = process.env.DRY_RUN === '1';
const RACE_END = Date.parse('2026-12-23T12:00:00Z');
const SPLIT_AT = Date.parse('2026-12-23T00:00:00Z');

// Liquid spot names on predicted.gg that also trade on Coinbase. The
// venue caps one order at 10% of the last minute's traded volume, so a
// name that cannot absorb a real position is excluded however strong its
// chart looks. That rule removes the thin altcoins from the book.
const UNIVERSE = [
  'BTC-USD', 'ETH-USD', 'SOL-USD', 'XRP-USD', 'HYPE-USD',
  'DOGE-USD', 'LINK-USD', 'ADA-USD',
];
const MAX_ASSET_FRAC = 0.08;   // one name never takes the whole book
const MIN_TRADE_FRAC = 0.0015; // small rebalances count toward the fill gate
const TRANCHES = 4;            // build exposure in four prints, 15 min apart

if (!KEY) throw new Error('CT_API_KEY is required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

function loadState() {
  if (existsSync(STATE_PATH)) {
    try { return JSON.parse(readFileSync(STATE_PATH, 'utf8')); } catch { /* fall through */ }
  }
  return { seq: 0, tranche: 0, peakEquity: 0, startEquity: 0, splitEquity: 0, cooldownUntil: 0 };
}
function saveState(state) {
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n');
}

async function api(path, init = {}) {
  // Retry transient network failures. An order post retries with the exact
  // same body, so its client_order_id is unchanged and the venue can dedupe
  // it; a fresh sequence number would double the order, so never mint one
  // inside a retry. The first live run lost several ticks to bare
  // "fetch failed" errors, so the underlying cause is kept in the message.
  const attempts = 4;
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const res = await fetch(API + path, {
        ...init,
        signal: AbortSignal.timeout(20000),
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'user-agent': 'Mozilla/5.0 (compatible; NorthstarMomentum/1.0)',
          authorization: `Bearer ${KEY}`,
          ...(init.headers || {}),
        },
      });
      const text = await res.text();
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
        err.status = res.status;
        throw err;
      }
      return JSON.parse(text);
    } catch (err) {
      lastError = err;
      // A venue refusal (for example the volume cap) is an answer, not a
      // network failure: surface it at once so slicing can react.
      if (err.status && err.status < 500) break;
      if (attempt + 1 < attempts) await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
    }
  }
  const cause = lastError?.cause?.code || lastError?.cause?.message;
  if (cause && !String(lastError.message).includes(cause)) {
    lastError.message += ` (cause: ${cause})`;
  }
  throw lastError;
}

// Coinbase candles: [time, low, high, open, close, volume], newest first.
async function candles(symbol) {
  const url = `https://api.exchange.coinbase.com/products/${symbol}/candles?granularity=3600`;
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`candles ${symbol} HTTP ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows) || rows.length < 80) throw new Error(`candles ${symbol} too short`);
  const closes = rows.slice().reverse().map((r) => r[4]); // oldest first
  const dollarVolume = rows[1][5] * rows[1][4]; // last complete hour
  return { closes, dollarVolume };
}

function ema(values, span) {
  const k = 2 / (span + 1);
  let out = values[0];
  for (const v of values.slice(1)) out = v * k + out * (1 - k);
  return out;
}
function ret(closes, hours) {
  return closes[closes.length - 1] / closes[closes.length - 1 - hours] - 1;
}
function hourlyVol(closes) {
  const rets = [];
  for (let i = closes.length - 72; i < closes.length; i++) {
    rets.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  return Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length);
}

// Momentum score: recent strength counts most, the day trend confirms,
// and a name under its slow average is penalised even if it bounced.
function scoreSymbol({ closes, dollarVolume }) {
  const fast = ema(closes.slice(-60), 12);
  const slow = ema(closes.slice(-120), 48);
  const trend = fast / slow - 1;
  const raw = 0.45 * ret(closes, 6) + 0.30 * ret(closes, 3) + 0.25 * ret(closes, 24) + 0.6 * trend;
  const vol = hourlyVol(closes);
  // Divide by a volatility factor: a wild name must earn its concentration,
  // because split-to-split variance is exactly what the score taxes.
  const score = raw / (1 + 35 * vol);
  return { score, price: closes[closes.length - 1], vol, dollarVolume, r3: ret(closes, 3), trend };
}

// Total exposure follows tape strength. Cash scores exactly par and par
// takes no prize, so even a weak tape keeps a small long book; a strong
// tape justifies going close to fully invested in the leaders.
function exposureFor(bestScore) {
  if (bestScore > 0.008) return 0.90;
  if (bestScore > 0.004) return 0.78;
  if (bestScore > 0.0015) return 0.62;
  if (bestScore > 0) return 0.45;
  return 0.22;
}

async function placeOrder(state, order) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  const body = { client_order_id: clientOrderId, asset_class: 'crypto', type: 'market', time_in_force: 'gtc', ...order };
  if (DRY) {
    console.log(`[dry] ${body.side} ${body.symbol} ${body.notional || body.qty} id=${clientOrderId}`);
    return { dry: true };
  }
  saveState(state); // persist the sequence number before the order leaves
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  const status = accepted.order?.status || 'accepted';
  console.log(`${new Date().toISOString()} ${body.side} ${body.symbol} ${body.notional || body.qty} id=${clientOrderId} status=${status}`);
  return accepted;
}

// The venue refuses an order above 10% of the last minute's volume and
// answers with the largest quantity it would take. Work with that rule
// instead of fighting it: send the size the venue allows, wait for the
// minute window to roll, and send the next slice, until the target is
// reached or the slices get too small to matter.
async function placeChunked(state, symbol, side, totalUsd, price, heldQty = 0) {
  let remaining = totalUsd;
  let sliceCapUsd = Infinity;
  for (let chunk = 0; chunk < 24 && remaining > 50; chunk++) {
    // The cap moves with the minute window, and a slice sized at 95% of a
    // stale cap was refused again in live trading, so slices use 60% of
    // the last cap the venue quoted and shrink further on each refusal.
    const sliceUsd = Math.min(remaining, sliceCapUsd);
    const order = side === 'buy'
      ? { symbol, side, notional: sliceUsd.toFixed(2) }
      : { symbol, side, qty: String(Math.min(heldQty, sliceUsd / price)) };
    try {
      await placeOrder(state, order);
      remaining -= sliceUsd;
      if (side === 'sell') heldQty -= sliceUsd / price;
      if (remaining > 50) await new Promise((r) => setTimeout(r, 62000));
    } catch (err) {
      const match = /"max_qty":"([0-9.]+)"/.exec(err.message);
      if (!match) throw err;
      sliceCapUsd = Number(match[1]) * price * 0.6;
      if (!(sliceCapUsd > 50)) {
        console.warn(`${symbol} too thin right now, cap about $${sliceCapUsd.toFixed(0)}, skipping`);
        return false;
      }
    }
  }
  return remaining <= 50;
}

async function tick(state) {
  const now = Date.now();
  if (now > RACE_END - 10 * 60 * 1000) {
    console.log('race window nearly over, holding positions to the mark');
    return false;
  }
  const account = await api('/v1/account');
  const equity = Number(account.equity);
  if (!state.startEquity) state.startEquity = equity;
  state.peakEquity = Math.max(state.peakEquity || equity, equity);
  if (now >= SPLIT_AT && !state.splitEquity) {
    state.splitEquity = equity;
    console.log(`split 1 closed near equity ${equity.toFixed(2)} (start ${state.startEquity.toFixed(2)})`);
  }
  const drawdown = 1 - equity / state.peakEquity;

  const scored = [];
  for (const symbol of UNIVERSE) {
    try {
      const s = scoreSymbol(await candles(symbol));
      scored.push({ symbol, ...s });
    } catch (err) {
      console.warn(`skip ${symbol}: ${err.message}`);
    }
  }
  scored.sort((a, b) => b.score - a.score);
  console.log('leaders ' + scored.slice(0, 4).map((s) => `${s.symbol} ${(s.score * 100).toFixed(2)}`).join(' '));

  let exposure = exposureFor(scored[0]?.score ?? 0);
  // Protect a strong first split: variance in split 2 is what MPPM taxes.
  if (state.splitEquity && state.splitEquity / state.startEquity - 1 > 0.015) exposure *= 0.55;
  // Behind after split 1, the prize bands reward catching up, so stay full.
  // Drawdown brake: a book bleeding from its peak gets cut, not averaged.
  if (drawdown > 0.04) {
    exposure = 0;
    state.cooldownUntil = now + 2 * 3600 * 1000;
    console.log(`drawdown ${(drawdown * 100).toFixed(2)}% over 4%, flattening and cooling down`);
  } else if (drawdown > 0.025) {
    exposure *= 0.5;
    console.log(`drawdown ${(drawdown * 100).toFixed(2)}%, halving exposure`);
  }
  if (now < (state.cooldownUntil || 0) && exposure > 0) exposure = Math.min(exposure, 0.15);

  // Build in tranches so one bad print cannot set the whole entry price,
  // and so the fill count clears the activity gate early.
  state.tranche = Math.min(TRANCHES, (state.tranche || 0) + 1);
  const buildFrac = state.tranche / TRANCHES;

  const leaders = scored.filter((s) => s.score > 0 && s.r3 > -0.02 && s.dollarVolume > 80000).slice(0, 4);
  const picks = leaders.length ? leaders : scored.slice(0, 1);
  const weightSum = picks.reduce((a, s) => a + Math.sqrt(Math.max(s.score, 0.0004)), 0);
  const targets = new Map();
  for (const s of picks) {
    const frac = Math.min(MAX_ASSET_FRAC, exposure * buildFrac * Math.sqrt(Math.max(s.score, 0.0004)) / weightSum);
    targets.set(s.symbol, { frac, price: s.price });
  }

  const posList = await api('/v1/positions');
  const positions = new Map((posList.items || []).map((p) => [String(p.symbol), p]));
  const symbols = new Set([...targets.keys(), ...positions.keys()]);

  for (const symbol of symbols) {
    const pos = positions.get(symbol);
    const heldQty = pos ? Number(pos.qty) : 0;
    const mark = pos?.mark_price != null ? Number(pos.mark_price) : targets.get(symbol)?.price;
    if (!mark || !(mark > 0)) continue;
    const heldValue = heldQty * mark;
    const targetValue = (targets.get(symbol)?.frac || 0) * equity;
    const delta = targetValue - heldValue;
    if (Math.abs(delta) < equity * MIN_TRADE_FRAC) continue;
    try {
      if (delta > 0) {
        const fresh = await api('/v1/account');
        const notional = Math.min(delta, Math.max(Number(fresh.cash) - equity * 0.02, 0));
        if (notional < equity * MIN_TRADE_FRAC) continue;
        await placeChunked(state, symbol, 'buy', notional, mark);
      } else if (heldQty > 0) {
        await placeChunked(state, symbol, 'sell', Math.abs(delta), mark, heldQty);
      }
    } catch (err) {
      // One refused name must not stop the rest of the book.
      console.warn(`${symbol} order failed: ${err.message.slice(0, 200)}`);
    }
  }
  saveState(state);
  console.log(`tick done equity=${equity.toFixed(2)} exposure=${exposure.toFixed(2)} tranche=${state.tranche}/${TRANCHES} seq=${state.seq}`);
  return true;
}

const state = loadState();
console.log(`Northstar Momentum starting, commit8=${COMMIT8}, tick=${TICK_SEC}s, dry=${DRY}`);
for (;;) {
  try {
    const keepGoing = await tick(state);
    if (!keepGoing || ONCE) break;
  } catch (err) {
    console.error(`${new Date().toISOString()} tick error: ${err.message}`);
    saveState(state);
    if (ONCE) process.exit(1);
  }
  await new Promise((r) => setTimeout(r, TICK_SEC * 1000));
}
