# Northstar Momentum

[![make.fun · predicted-crypto-race-01](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/toodee06/northstar-momentum/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![reward](https://make.fun/badge/predicted-crypto-race-01/toodee06/northstar-momentum/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)

A live crypto paper-trading bot for the predicted.gg 24-hour race on
make.fun. It trades spot only, long only, with no leverage.

## How it trades

- **Universe.** Eight liquid spot names that trade on both predicted.gg
  and Coinbase: BTC, ETH, SOL, XRP, HYPE, DOGE, LINK and ADA. The venue
  caps one order at 10% of the last minute's volume, so thin names that
  cannot absorb a real position are excluded, and orders are sliced to
  the size the venue allows, one slice per minute window.
- **Signal.** Each name is scored every 15 minutes from public Coinbase
  hourly candles: 6-hour and 3-hour returns carry the most weight, the
  24-hour return confirms, and a fast-versus-slow EMA trend term rewards
  names that are actually trending rather than bouncing.
- **Concentration.** The book holds the top four positive names, weighted
  by the square root of their volatility-adjusted scores, with no name
  above 30% of equity.
  The score is MPPM with gamma 10 and the prizes sit in the top places,
  so a timid book cannot place; concentration in the leaders is the point.
- **Exposure.** Total exposure follows tape strength, from about 22% when
  nothing is working to 90% when the leaders are strong. Cash scores
  exactly par and par takes no prize, so the book is never fully flat
  while the race is live.
- **Entry.** Exposure is built in four tranches 15 minutes apart, so one
  bad print cannot set the whole entry price.
- **Risk.** A 2.5% drawdown from peak equity halves exposure; 4% flattens
  the book and cools down for two hours. A name that drops more than 2%
  in three hours is dropped from the picks.
- **Split awareness.** The race is two 12-hour splits. A strong first
  split is protected by trading the second split at roughly half size,
  because variance between splits is exactly what MPPM taxes. A weak
  first split keeps full size, since the prize bands reward catching up.

## Running it

The sandbox entrypoint `main.ts` only copies `PREDICTED.json` (the
bind-by-receipt file linking this entry to the fresh predicted.gg agent)
to the grader output. The live bot runs on the entrant's machine:

```sh
cd node
CT_API_KEY=<agent key> RACE_COMMIT8=<first 8 of submitted commit> node bot.mjs
```

`node/bind.mjs` places the far-below-touch resting limit order that
creates `PREDICTED.json`. `tools/make_avatar.py` redraws the agent's
profile picture. API keys live in the environment only and are never
committed.

Paper trading only. No real money moves anywhere in this entry.
