# Strategy — BTC Ledger bot

## Idea in one line

Enter once per asset on a confirmed multi-horizon uptrend, then hold through
the noise to the end of the window. The only exit is the drawdown brake.

## Why this shape (measured, not assumed)

The practice window (1–4 Dec 2026, 288 steps) was graded locally with the
kit's grader, same conditions throughout:

- One-candle momentum baseline: score 0.621, final 0.788 BTC, 21.2%
  drawdown, 440 trades — churn plus the 0.3% fee per trade destroys it.
- Active multi-horizon trend follower with early exits and pyramiding:
  score 0.959, final 0.980 BTC, 2.1% drawdown, 11 trades — better, but it
  still sold pullbacks at a loss and then sat out the rally.
- This bot (enter once, hold): score 1.056, final 1.080 BTC, 2.2%
  drawdown, 3 trades, 0 rejected decisions.

At 15 minutes the per-candle drift is tiny next to the noise, so chasing
every swing pays fees and buys high / sells low. A single confirmed entry
per asset and holding through pullbacks captures the drift instead. The
final window is different data, so nothing here is tuned to the last digit:
thresholds are round, and neighbouring variants scored within ~0.3% of each
other.

## Signals (per asset, independent)

- **Multi-horizon momentum:** log returns over the last 4 candles (1 h) and
  the last 12 candles (3 h), averaged. A single candle's direction is noise;
  two horizons agreeing is a trend.
- **EMA confirmation:** fast EMA (~8 candles) above slow EMA (~16 candles)
  confirms an uptrend before any buy.
- **Volatility normalisation:** the combined signal is divided by the
  volatility of an 8-candle move (recent per-candle log-return std × √8).
  The bot trades the *strength* of the trend relative to recent noise, not
  raw percent moves. No new buys when per-candle volatility is above 2%.

## Entries and exits

- **One buy per asset:** 30% of total holdings when the normalised score is
  above +0.4, the fast EMA is above the slow EMA, volatility is calm, and
  equity drawdown is under 4%. At 30% each, all three assets can fit
  (90% maximum exposure, 10% BTC buffer).
- **No pyramiding, no exit on a wobble.** A position that is held stays
  held: every exit plus re-entry costs 0.6% round-trip, and pullbacks at
  this horizon are noise.
- **Warm-up:** no signals until 17 candles of history per asset.
- **Tail rule:** no new buys in the last 12 steps of the window — a position
  opened there could not be unwound before the final sale.

## Drawdown control (on the bot's own ledger)

The bot keeps a faithful paper ledger: BTC balance, per-asset quantities,
pending orders settled exactly as the rules settle them (fill at the next
candle's open, 0.3% fee, floor arithmetic). Total holdings E is the balance
plus positions at latest close.

- Drawdown ≥ 4% from the equity peak: no new buys.
- Drawdown ≥ 6%: liquidate every position (sell 100% per asset as its lines
  arrive) and stay out of new buys until the drawdown recovers below 1%.
  This is the crash protection for a final window that turns against the
  alts instead of with them.

## What it does not do

- No buy-and-hold from step zero: every position needs a live confirmed
  uptrend to be opened.
- No churn: at most one buy per asset per window, so the fee is paid only
  on meaningful decisions.
- No float money math: prices and quantities are BigInt; floats are used
  only for signal ratios (log returns, EMAs, volatility).
- No randomness, no network, no state between runs: two runs answer every
  line identically (verified: the grader's L1 regrade reproduced the run
  byte for byte).
