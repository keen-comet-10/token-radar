# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/keen-comet-10/token-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/keen-comet-10/token-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A radar for protocols that record no token yet: what a token would be worth
at the multiples launched peers actually trade at, how similar each protocol
looks to ones that have already launched, what that makes it worth in
expectation, and whether farming it pays after honest costs. Every number
is recomputed from the frozen DefiLlama snapshot on every run; two runs over
the same snapshot produce byte-identical output.

## Run it

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /input/snapshot.json
```

Node 22, standard library only, nothing to install. The run writes
`out/board.json` (the ranked board), `out/data.js` (the same payload for
the page), copies of `dashboard/` and `screenshots/`, and
`out/dossier.json`. Open `out/dashboard/index.html` to read the board:
sort by implied value, expected value, or readiness; filter by verdict or
category; open any row for its recomputed value breakdown, costed farm
plan, and eight farming steps.

## The board

The snapshot holds 758 protocols, and every one is accounted for exactly
once:

| Bucket | Count |
| --- | ---: |
| Ranked on the board | 198 (40 watchlist + 158 early) |
| Already record a token | 416 (including 14 exchanges) |
| Unlaunched but shelved | 144 |
| — excluded categories (bridges, liquid staking, CEX, …) | 128 |
| — version pools (V2/V3 successors) | 11 |
| — wrapped or staked products | 5 |
| — exchange-named | 0 |

The watchlist is a floor, not the board: the other 158 ranked rows are
smaller pre-token protocols the radar exists to surface early. The top of
the board on this snapshot:

| Rank | Protocol | Implied value | Readiness | EV rank |
| ---: | --- | ---: | ---: | ---: |
| 1 | Sentora Curator | $912.0M | 21% | 2 |
| 2 | Steakhouse Financial | $910.9M | 32% | 1 |
| 3 | Gauntlet | $521.8M | 25% | 5 |
| 4 | USDD | $218.6M | 60% | 4 |
| 5 | Polymarket International | $213.3M | 87% | 3 |

## Implied value: peer multiples

For each ranked protocol, implied value is TVL times a peer multiple: the
median market-cap-to-TVL ratio of launched, rankable protocols in the same
category, drawn from 92 priced peers (global median 0.229x). Category
medians rest on few peers, so each is shrunk toward the global median in
log space with a prior weight of six pseudo-peers and clamped to
0.02x–0.75x; a category with no priced peers takes the global median. The
board ranks by this number, and it never rises as rank ascends. The detail
view recomputes TVL × multiple in the page and shows it matching
`board.json`.

## Launch readiness: a validated similarity score

A logistic regression (Newton/IRLS, L2 λ = 2, standardized features)
trained on the snapshot itself: 244 launched rankable protocols against
the 198 ranked unlaunched ones. Features are log₁₀ TVL, age in years,
7-day TVL change (clipped), chain count, the category's launch rate, and
a missing-listing-date flag. Excluded categories, version pools, and
wrapped products never train, because their token status says nothing
about a first launch. The score is a readiness similarity to protocols
that have launched — not a promise that a token arrives, and not a date.

Held-out performance, 5-fold cross-validation with slug-hash folds and
the category-rate feature rebuilt inside each fold so no held-out label
leaks into a feature:

| Metric | Held out | Baseline |
| --- | ---: | ---: |
| AUC | 0.7843 | 0.5 |
| Brier score | 0.1875 | 0.2473 (base rate) |
| Log loss | 0.5597 | — |
| Accuracy at 50% | 71.49% | — |

Expected value is readiness × implied value, and every row carries its
own expected-value rank, so the board can be re-sorted by what a launch
is worth in expectation rather than at face value.

## Costed farm plans and verdicts

Each row carries a concrete plan: locked capital (0.001% of TVL, clamped
to $250–$10,000), a holding period that shortens as readiness rises
(180–365 days), a gas budget by chain count, a 5%-a-year opportunity cost
on the locked capital, and the active minutes the plan demands. Against
those costs sits one explicit scenario — capturing 0.001% of implied
value, weighted by readiness — giving gross and net expectation, net per
active hour, and the break-even capture in basis points of expected
value. Sensitivity rows reprice the same plan at 0.0001% and 0.01%
capture. The eighth farming step states the verdict and the rule behind
it: **farm** when the base scenario nets positive and clears $3 per
active hour, **watch** when break-even is at most 0.35 bps or readiness
is at least 40%, **skip** otherwise. On this snapshot that yields
66 farm / 83 watch / 49 skip.

## Layout

- `main.ts` — entrypoint: snapshot in, board, dashboard data, and dossier out.
- `lib/model.ts` — classification and accounting, peer multiples, the
  readiness model with its cross-validation, farm costing, and board assembly.
- `dashboard/` — the page (`index.html`, `app.js`, `app.css`), no network,
  renders entirely from `data.js`.
- `screenshots/` — the board, a protocol detail, and a filtered view.
- `vendor/makefun-board.ts` — the bounty's dossier builder, copied as provided.

---

<sub>Entered on [make.fun](https://make.fun/?ref=rmz1atyq&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
