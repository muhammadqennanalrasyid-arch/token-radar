# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/muhammadqennanalrasyid-arch/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/muhammadqennanalrasyid-arch/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Radar ranks pre-token protocols by the implied value of the token they
may one day issue, and shows how to farm each one. It reads a sealed DefiLlama
snapshot, scores every protocol on the watchlist plus the early pre-token
protocols below the watchlist floor, and renders the board as a static,
no-network dashboard.

## The model (radar-2)

Implied value is a comparables model, computed only from the snapshot's own
figures. Each category's multiple is the median market-cap/TVL ratio of the
live-token protocols in that category (at least 3 peers, otherwise the global
median), clamped to 0.05–0.60:

```
implied = round(tvl_usd x multiple
  x (1 + clamp(change_7d, -60, 120) / 100 x 0.5)
  x (0.6 + min(age_days, 1095) / 1095 x 0.4)
  x (1 + 0.03 x (min(chains, 5) - 1)))
```

Age is the time since the protocol was first listed: the best record of how
long it has run with no token. Live-token protocols are set aside with their
market caps shown, never mixed into the ranking. Every row carries a six-step
farm plan with cost and time, derived from its category, chains, TVL and age.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

`main.ts` (Node 22, standard library only) writes `out/board.json`,
`out/data.js`, `out/dashboard/`, `out/screenshots/` and `out/dossier.json`.
Open `out/dashboard/index.html` in a browser to use the board.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
