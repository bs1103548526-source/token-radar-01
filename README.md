# Token Launch Radar — make.fun token-radar-01 entry

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/bs1103548526-source/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/bs1103548526-source/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A radar of the protocols that record no token yet, ranked by an implied token value
derived from the sealed DefiLlama snapshot (2026-11-14).

## Model

```
implied value = TVL x category multiple x growth factor x age factor
```

- **Category multiple**: the median market-cap-to-TVL of the snapshot's own token
  protocols in the same category, winsorized at 2.0x, shrunk toward the global median
  (weight 12) and clamped to [0.05, 0.6]. Categories with no token protocol take the
  global median.
- **Growth factor**: 1 + clamp(7-day TVL change, -40, +40) x 0.005, clamped to [0.80, 1.20].
- **Age factor**: 0.92 for a newly listed protocol, rising to 1.00 at 3 years of no-token runtime.

The board ranks launch candidates only: protocols that record no token and are not
a wrapped, staked or bridged product of a token that already trades, not a versioned
deployment and not an exchange's own product — the same exclusions the house used to
draw the watchlist, extended below the $50M floor. All 40 watchlist protocols are
covered; the board holds every candidate the snapshot yields.

## Run

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

Node 22.18+, standard library only, no network. Writes `board.json`, `data.js`,
`dashboard/`, `screenshots/` and `dossier.json` into the output directory.

## Dashboard

`dashboard/` is a static page (no network): a sortable, filterable board, a detail
view for every protocol with its model math and farm plan, and the already-trading
protocols set aside as comparables.
