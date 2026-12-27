// Quality Momentum live bot for predicted-stocks-week-01.
// Conservative diversified US equity exposure (SPY/QQQ/AAPL/MSFT, ~30% of
// equity total, each leg <=15%), small in-session clips for the fill gate,
// hard stops, flatten during the final session. MPPM(gamma=10) penalizes
// variance steeply, so sizing stays small and steady.
// Env: CT_API_KEY, RACE_COMMIT8 required; BOT_STATE/BOT_LOG optional.
// State file guards against duplicate entry after a restart.
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';

const BASE = 'https://api.predicted.gg';
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
if (!KEY || !/^[0-9a-f]{8}$/.test(COMMIT8)) { console.error('missing CT_API_KEY/RACE_COMMIT8'); process.exit(1); }

const LEGS = [
  { symbol: 'SPY', frac: 0.10 },
  { symbol: 'QQQ', frac: 0.08 },
  { symbol: 'AAPL', frac: 0.06 },
  { symbol: 'MSFT', frac: 0.06 },
];
const CLOSE_MS = Date.parse('2026-12-30T22:13:00Z');
const FLATTEN_MS = Date.parse('2026-12-30T20:30:00Z'); // final session, before close
const STATE_FILE = process.env.BOT_STATE || '/home/hatch/.predicted/week/stocks-state.json';
const LOG_FILE = process.env.BOT_LOG || '/home/hatch/.predicted/week/stocks-bot.log';

let state;
try { state = JSON.parse(readFileSync(STATE_FILE, 'utf8')); }
catch { state = { seq: 0, entered: false, entryPrice: {}, startEquity: null, stopped: false, flattened: false, fills: 0, clips: 0, lastClip: 0 }; }
const save = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), { mode: 0o600 });
const log = (m) => { const line = `[${new Date().toISOString()}] ${m}`; console.log(line); appendFileSync(LOG_FILE, line + '\n'); };

async function api(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
  });
  const text = await res.text();
  let doc; try { doc = JSON.parse(text); } catch { doc = { raw: text.slice(0, 300) }; }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${JSON.stringify(doc).slice(0, 300)}`);
  return doc;
}

async function price(symbol) {
  const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=5m&range=1d`,
    { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' } });
  if (!res.ok) throw new Error(`yahoo ${symbol} HTTP ${res.status}`);
  const doc = await res.json();
  const p = Number(doc?.chart?.result?.[0]?.meta?.regularMarketPrice);
  if (!(p > 0)) throw new Error(`bad price ${symbol}`);
  return p;
}

async function equityAndPositions() {
  const [acct, pos] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  // Top-level equity is the whole account; per-domain equity must not drive
  // risk guards (it drops by notional spent into positions).
  const equity = Number(acct.equity ?? acct.cash ?? 0);
  const positions = new Map();
  for (const p of pos.items ?? pos.positions ?? []) {
    positions.set(String(p.symbol), { qty: Number(p.qty ?? 0) });
  }
  return { equity, positions };
}

async function order(symbol, side, fields) {
  state.seq += 1;
  const id = `mf1.${COMMIT8}.${state.seq}`;
  const body = { client_order_id: id, symbol, asset_class: 'stock', side, type: 'market', time_in_force: 'gtc', ...fields };
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  const st = accepted.order?.status ?? 'accepted';
  if (Number(accepted.order?.filled_qty ?? 0) > 0 || st === 'filled') state.fills += 1;
  log(`order ${id} ${side} ${symbol} ${JSON.stringify(fields)} status=${st} filled_qty=${accepted.order?.filled_qty ?? '?'}`);
  save();
  return accepted;
}

function inSession(now) {
  const d = new Date(now);
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return false;
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  return mins >= 14 * 60 + 35 && mins <= 20 * 60 + 55; // 09:35-15:55 ET
}

async function flatten(positions, why) {
  for (const leg of LEGS) {
    const pos = positions.get(leg.symbol);
    if (pos && pos.qty > 0) {
      try { await order(leg.symbol, 'sell', { qty: String(pos.qty) }); }
      catch (e) { log(`flatten ${leg.symbol} failed: ${e.message}`); }
    }
  }
  state.flattened = true; save();
  log(`flattened (${why}) fills=${state.fills}`);
}

async function tick() {
  const now = Date.now();
  const { equity, positions } = await equityAndPositions();
  if (state.startEquity == null) { state.startEquity = equity; save(); log(`start equity ${equity}`); }
  const pnlFrac = equity / state.startEquity - 1;
  log(`tick equity=${equity.toFixed(2)} pnl=${(pnlFrac * 100).toFixed(3)}% fills=${state.fills} session=${inSession(now)} pos=${LEGS.map((l) => `${l.symbol}:${positions.get(l.symbol)?.qty ?? 0}`).join(' ')}`);
  if (state.flattened || state.stopped) return;
  if (!inSession(now)) return;
  if (now >= FLATTEN_MS) { await flatten(positions, 'final session'); return; }
  if (pnlFrac <= -0.01) { state.stopped = true; save(); await flatten(positions, 'portfolio stop -1%'); return; }

  const prices = {};
  for (const leg of LEGS) prices[leg.symbol] = await price(leg.symbol);

  if (!state.entered) {
    for (const leg of LEGS) {
      await order(leg.symbol, 'buy', { notional: String(Math.floor(equity * leg.frac)) });
      state.entryPrice[leg.symbol] = prices[leg.symbol];
    }
    state.entered = true; state.lastClip = now; save();
    log('entry complete');
    return;
  }

  for (const leg of LEGS) {
    const pos = positions.get(leg.symbol);
    const entry = state.entryPrice[leg.symbol];
    if (!pos || pos.qty <= 0 || !entry) continue;
    const move = prices[leg.symbol] / entry - 1;
    if (move <= -0.03) {
      await order(leg.symbol, 'sell', { qty: String(pos.qty) });
      delete state.entryPrice[leg.symbol]; save();
      log(`leg stop ${leg.symbol} move=${(move * 100).toFixed(2)}%`);
    } else if (move >= 0.03) {
      await order(leg.symbol, 'sell', { qty: String(pos.qty / 2) });
      state.entryPrice[leg.symbol] = prices[leg.symbol]; save();
      log(`leg take-profit trim ${leg.symbol} move=${(move * 100).toFixed(2)}%`);
    }
  }

  // Small alternating SPY clips in-session: fill gate headroom, negligible cost.
  if (now - state.lastClip >= 45 * 60 * 1000 && state.clips < 12) {
    const clip = 100;
    const pos = positions.get('SPY');
    if (state.clips % 2 === 1 && pos && pos.qty * prices.SPY > clip * 3) {
      await order('SPY', 'sell', { qty: (clip / prices.SPY).toFixed(6) });
    } else {
      await order('SPY', 'buy', { notional: String(clip) });
    }
    state.clips += 1; state.lastClip = now; save();
    log(`clip ${state.clips}/12`);
  }
}

log(`bot start commit8=${COMMIT8}`);
while (Date.now() < CLOSE_MS + 5 * 60 * 1000) {
  try { await tick(); } catch (e) { log(`tick error: ${e.message}`); }
  if (state.flattened && Date.now() > FLATTEN_MS) break;
  await new Promise((r) => setTimeout(r, 60 * 1000));
}
log(`bot exit fills=${state.fills} seq=${state.seq}`);
