# Token Radar

![token-radar-01](https://make.fun/badge/token-radar-01.svg)
![rank](https://make.fun/badge/token-radar-01/keen-comet-10/token-radar/rank.svg)
![reward](https://make.fun/badge/token-radar-01/keen-comet-10/token-radar/reward.svg)

Entry for the [token-radar-01](https://make.fun/bounty/token-radar-01)
bounty on [make.fun](https://make.fun). The program reads the sealed
DefiLlama snapshot (758 protocols, fetched 2026-11-14), separates the
416 protocols whose token already trades from the 342 that have none,
and ranks 198 pre-token protocols — the 40 watchlist names plus 158
earlier ones — by an implied token value derived from the snapshot's
own figures. The remaining 144 pre-token protocols are shelved with
the reason counted on the dashboard: 128 in excluded categories
(bridges, liquid staking/restaking, restaked BTC, CEX), 11 version
pools, 5 wrapped/staked products, 0 exchange-named. Nothing is
silently dropped: 198 + 416 + 144 = 758.

## Value model

Each ranked protocol's implied value is its TVL times a peer multiple.
The multiple comes from launched peers that carry a market cap (92 of
them): the category median mcap/TVL, shrunk in log space toward the
global median multiple (0.229x) with a prior weight of 6, then
clamped to 0.02x–0.75x. Rank 1 is the highest implied value; the
board is monotone by construction.

## Readiness model (launch probability)

A protocol's `launch_probability` estimates how much it resembles
protocols that already have a token — a readiness score, not a
promise that a token launches or when. It is an ensemble of a
handwritten gradient-boosting model and an L2 logistic regression,
averaged with a weight chosen on inner folds and Platt-calibrated on
inner out-of-fold predictions. Features cover TVL level and shape,
age since listing (with a missing-listing indicator), seven-day TVL
change, chain footprint (count plus fold-internal chain launch-rate
encodings), category launch-rate encoding computed inside each
training fold, TVL position within its category, and name/slug shape.
Market cap is never a feature: it exists only once a token trades,
so it would leak the label.

Training rows are the 442 rankable protocols (244 launched,
198 pre-token). Validation is slug-hash 5-fold cross-validation with
all predictions held out; hyperparameters are fixed priors and the
ensemble weight, boosting configuration and calibration are selected
on inner folds only, never on the reported folds.

| metric | radar-4 | radar-3 |
| --- | --- | --- |
| AUC | 0.7981 | 0.7843 |
| Brier | 0.1827 | 0.1875 |
| log loss | 0.5458 | 0.5597 |
| accuracy | 0.7217 | 0.7149 |

Expected value is probability times implied value; the dashboard can
re-sort the board by expected value (`ev_rank`) without changing the
implied-value rank the gate reads.

## Farm plan

Every row carries a costed plan, not just a verdict. Capital is
0.001% of TVL clamped to $250–$10,000; costs are gas by chain count,
a 5%/yr opportunity cost over the holding window, and active minutes
converted at the plan's own rate. The base scenario captures 0.001%
of implied value, probability-weighted; the detail view also shows
0.0001% and 0.01% capture sensitivities and the break-even capture in
basis points of expected value. Verdicts: `farm` when expected net is
positive and at least $3 per active hour, `watch` when break-even is
at most 0.35 bps or readiness is at least 40%, otherwise `skip`.
The eight `farm_steps` per row walk through checking the protocol,
sizing, entering, holding, monitoring for a token announcement, and
the exit, with the row's own numbers in the text.

## Run

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts \
  --input ../token-radar-01-kit/input/snapshot.json
```

Writes `board.json`, `data.js`, `dashboard/`, `screenshots/` and
`dossier.json` into the output directory. Two runs on the same
snapshot are byte-identical: every random choice in training comes
from a fixed-seed generator and all sorting is total.

## Layout

- `main.ts` — entrypoint: snapshot in, board/dashboard/dossier out.
- `lib/model.ts` — classification, peer-multiple value model,
  readiness ensemble, farm costing, board assembly.
- `dashboard/` — static page reading `window.RADAR_DATA`.
- `screenshots/` — board, detail and filtered captures at 1440×900.
- `vendor/makefun-board.ts` — the kit's dossier library, unchanged.
