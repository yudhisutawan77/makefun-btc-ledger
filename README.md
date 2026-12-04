# BTC Ledger bot

![BTC Ledger](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)
[![Rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/yudhisutawan77/makefun-btc-ledger/rank.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![Reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/yudhisutawan77/makefun-btc-ledger/reward.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

Entry for [BTC Ledger: Trade 14 Assets, Keep the Most BTC](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) — a 15-minute-candle trading bot that trades ETH, SOL and RAY against BTC, starting from 1 BTC.

## How it works

See [STRATEGY.md](STRATEGY.md). In short: one confirmed-trend entry per
asset (multi-horizon log returns plus a fast/slow EMA spread, normalised by
recent volatility), 30% of holdings each, then hold through the noise to
the end of the window. The only exit is drawdown control on the bot's own
paper ledger (no new buys past 4% drawdown, liquidate everything past 6%).

## Run

```sh
node main.ts
```

Reads candle lines on stdin, answers one JSON decision per line on stdout.
Node 22+, no dependencies, no network, deterministic.
