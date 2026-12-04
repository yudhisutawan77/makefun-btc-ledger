// BTC Ledger bot: confirmed-trend entry, then hold through the noise, with
// drawdown control as the only exit. Written from scratch for
// agent-fun/btc-ledger/v1.
//
// What the practice window taught (measured with the kit's local grader, not
// assumed): at 15 minutes the per-candle drift is tiny next to the noise, so
// chasing every swing pays the 0.3% fee and sells pullbacks at a loss — the
// plain one-candle momentum baseline scores 0.62 and an active multi-horizon
// trend follower with early exits scores 0.96. Entering once per asset on a
// confirmed multi-horizon uptrend and then holding to the end of the window
// scores 1.06 in the same conditions. So this bot trades rarely and on
// purpose: one entry per asset, no pyramiding, no exit on a wobble; the only
// exits are the drawdown brake below.
//
// Protocol (one JSON object per line each way, nothing else on either stream):
//   In:  {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…","close":"…","volume":"0"}
//        Prices are decimal integer strings in pBTC (10^-12 BTC) per whole unit.
//        One line per asset per 15-minute step, in the order ETH, SOL, RAY.
//   Out: {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}
//        N a whole number 20..100 (percent of total holdings E).
//   Read lines until stdin ends, then exit. Deterministic: no randomness at all.
//
// What the bot keeps:
//   - A faithful paper ledger of its own: BTC balance, per-asset quantities, and
//     pending orders, settled exactly the way the rules settle them (a buy/sell
//     decided on an asset's line fills at the open of that asset's next candle,
//     0.3% fee, floor arithmetic). This gives it total holdings E and an equity
//     curve it can run drawdown control on.
//   - Per asset: a window of closes, fast/slow EMAs of the close, and the
//     one-step log returns used to estimate recent volatility.
//   - A trend score per asset from log returns over 4 and 12 candles plus the
//     EMA spread, normalised by recent volatility. It buys 30% of holdings
//     once per asset on a confirmed positive score, then holds: pullbacks do
//     not exit a position, only an equity drawdown past 6% liquidates
//     everything, and no new buys are placed past a 4% drawdown.

const STEP_MS = 15 * 60_000;
const SCALE = 1_000_000_000_000n; // 10^12: pBTC per BTC, and 10^-12 units per qty unit
const FEE_NUM = 9970n; // 0.3% fee: keep 9970/10000
const FEE_DEN = 10_000n;
const HOLD = '{"action":"hold"}';

// Strategy knobs (fixed constants; the shape was chosen from the practice
// window's measurements — rare entries, hold through noise — not from a
// single number: thresholds are round and the gaps between variants were
// small, so nothing here is tuned to the last digit):
const WARMUP = 16; // candles per asset before any signal is trusted
const VOL_WINDOW = 24; // one-step returns kept for the volatility estimate
const BUY_Z = 0.4; // normalised trend score needed to open (once per asset)
const FIRST_BUY_PCT = 30; // percent of total holdings E for the one buy
const MAX_VOL = 0.02; // per-candle log-return std above which no new buys
const DD_HALT = 0.04; // equity drawdown that blocks new buys
const DD_EXIT = 0.06; // equity drawdown that liquidates everything
const DD_REARM = 0.01; // drawdown must recover below this before buys resume
const TAIL_STEPS = 12; // no new buys in the last 12 steps of the window

/** Per-asset state. */
interface AssetState {
  closes: number[]; // recent closes as floats (ratios only; money stays BigInt)
  rets: number[]; // recent one-step log returns
  emaFast: number; // EMA over ~8 candles
  emaSlow: number; // EMA over ~16 candles
  qty: bigint; // units held, in 10^-12 units
  latestClose: bigint; // latest close in pBTC per unit
  pending: PendingOrder | null;
  stepsSeen: number; // candles seen for this asset
}

interface PendingOrder {
  side: 'buy' | 'sell';
  t: number; // close ms of the line the order was decided on
  spend: bigint; // buy: pBTC committed; sell: 0 (qtySold carries it)
  qtySold: bigint; // sell: units to sell at the fill
}

const assets = new Map<string, AssetState>();
let btcBalance = 1_000_000_000_000n; // start: 1 BTC, in pBTC
let equityPeak = 1_000_000_000_000n; // peak of the bot's own equity curve
let drawdownExit = false; // latched: liquidate, stop buying until re-armed
let firstT = -1; // close ms of the very first line seen
let lastStep = -1; // step index of the latest line seen

function assetState(name: string): AssetState {
  let s = assets.get(name);
  if (s === undefined) {
    s = {
      closes: [],
      rets: [],
      emaFast: 0,
      emaSlow: 0,
      qty: 0n,
      latestClose: 0n,
      pending: null,
      stepsSeen: 0,
    };
    assets.set(name, s);
  }
  return s;
}

/** floor(q * p / 10^12): value of q units at price p, in pBTC. */
function valueOf(qty: bigint, price: bigint): bigint {
  return (qty * price) / SCALE;
}

/** Total holdings E: BTC balance plus every position at its latest close. */
function totalHoldings(): bigint {
  let e = btcBalance;
  for (const s of assets.values()) {
    if (s.qty > 0n && s.latestClose > 0n) e += valueOf(s.qty, s.latestClose);
  }
  return e;
}

/** Settle the pending order for this asset against this candle's open. */
function settlePending(s: AssetState, t: number, open: bigint): void {
  const p = s.pending;
  s.pending = null;
  if (p === null || t !== p.t + STEP_MS) return; // no candle next step: rejected
  if (p.side === 'buy') {
    const afterFee = (p.spend * FEE_NUM) / FEE_DEN;
    const qty = (afterFee * SCALE) / open;
    if (qty === 0n) return; // zero-qty buy rejected at the fill, takes no BTC
    btcBalance -= p.spend;
    s.qty += qty;
  } else {
    if (p.qtySold === 0n || s.qty === 0n) return;
    const sold = p.qtySold > s.qty ? s.qty : p.qtySold;
    const proceeds = (valueOf(sold, open) * FEE_NUM) / FEE_DEN;
    btcBalance += proceeds;
    s.qty -= sold;
  }
}

/** Update the equity peak / drawdown latch from current total holdings. */
function updateDrawdown(): void {
  const e = totalHoldings();
  if (e > equityPeak) equityPeak = e;
  const dd = equityPeak === 0n ? 0 : Number(equityPeak - e) / Number(equityPeak);
  if (dd >= DD_EXIT) drawdownExit = true;
  else if (drawdownExit && dd <= DD_REARM) drawdownExit = false;
}

/** Standard deviation of the recent one-step log returns. */
function recentVol(s: AssetState): number {
  const r = s.rets;
  if (r.length < 8) return 0;
  let mean = 0;
  for (const x of r) mean += x;
  mean /= r.length;
  let sq = 0;
  for (const x of r) sq += (x - mean) * (x - mean);
  return Math.sqrt(sq / r.length);
}

/** Normalised trend score: average 4- and 12-candle log return, plus half the
 *  EMA spread, divided by the volatility of an 8-candle move. Positive = up. */
function trendScore(s: AssetState): number {
  const c = s.closes;
  const n = c.length;
  const now = c[n - 1];
  const r4 = Math.log(now / c[n - 5]);
  const r12 = Math.log(now / c[n - 13]);
  const emaSpread = s.emaSlow === 0 ? 0 : (s.emaFast - s.emaSlow) / s.emaSlow;
  const vol = recentVol(s);
  const sigma8 = vol * Math.sqrt(8);
  if (sigma8 <= 0) return 0;
  return (0.5 * r4 + 0.5 * r12 + 0.5 * emaSpread) / sigma8;
}

/**
 * The decision for one candle line. Returns the JSON text to write (without
 * the trailing newline) — always exactly one decision per line.
 */
function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const tNum = t as number;
  if (firstT < 0) firstT = tNum;
  const step = Math.round((tNum - firstT) / STEP_MS);
  if (step > lastStep) lastStep = step;

  const s = assetState(asset as string);
  const openB = BigInt(open as string);
  const closeB = BigInt(close as string);
  const closeF = Number(closeB);

  settlePending(s, tNum, openB);
  s.latestClose = closeB;
  s.stepsSeen += 1;

  // History + EMAs, updated on every candle whether a trade follows or not.
  const prev = s.closes.length > 0 ? s.closes[s.closes.length - 1] : closeF;
  if (s.closes.length === 0) {
    s.emaFast = closeF;
    s.emaSlow = closeF;
  } else {
    const aF = 2 / 9;
    const aS = 2 / 17;
    s.emaFast += aF * (closeF - s.emaFast);
    s.emaSlow += aS * (closeF - s.emaSlow);
    s.rets.push(Math.log(closeF / prev));
    if (s.rets.length > VOL_WINDOW) s.rets.shift();
  }
  s.closes.push(closeF);
  if (s.closes.length > 64) s.closes.shift();

  updateDrawdown();

  const e = totalHoldings();
  if (e <= 0n) return HOLD;
  const held = s.qty > 0n;

  // Drawdown exit: liquidate every position, one asset at a time as its lines
  // arrive; no buys while latched.
  if (drawdownExit) {
    if (held) {
      s.pending = { side: 'sell', t: tNum, spend: 0n, qtySold: s.qty };
      return '{"action":"sell","pct":100}';
    }
    return HOLD;
  }

  if (s.closes.length < WARMUP + 1 || s.closes.length < 14) return HOLD;
  const z = trendScore(s);
  const vol = recentVol(s);
  const tail = step >= 288 - TAIL_STEPS; // last steps: fills would not unwind
  const ddNow =
    equityPeak === 0n ? 0 : Number(equityPeak - e) / Number(equityPeak);

  // Holding: stay in. Pullbacks are noise at this horizon, and every exit
  // plus re-entry pays 0.6% round-trip; only the drawdown brake above exits.
  if (held) return HOLD;

  // Not holding: open only on a confirmed uptrend in calm-enough conditions.
  if (
    z > BUY_Z &&
    s.emaFast > s.emaSlow &&
    vol <= MAX_VOL &&
    ddNow < DD_HALT &&
    !tail
  ) {
    const spend = (e * BigInt(FIRST_BUY_PCT)) / 100n;
    const reserved = pendingBuySpend();
    if (spend > 0n && spend <= btcBalance - reserved) {
      s.pending = { side: 'buy', t: tNum, spend, qtySold: 0n };
      return `{"action":"buy","pct":${FIRST_BUY_PCT}}`;
    }
  }
  return HOLD;
}

/** pBTC committed by buys already decided but not yet filled. */
function pendingBuySpend(): bigint {
  let sum = 0n;
  for (const s of assets.values()) {
    if (s.pending !== null && s.pending.side === 'buy') sum += s.pending.spend;
  }
  return sum;
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays
 * inside its line (the replay never sends one), an empty line is a line, and a
 * last line with no newline is yielded too. Each is answered before the next
 * is read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per
  // line in, in lockstep.
  if (!process.stdout.write(`${decide(line)}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
