// Token Radar model: peer-multiple implied values, a cross-validated launch
// readiness model, and costed farm plans, all derived from the frozen
// DefiLlama snapshot alone. Nothing here reads the clock or the network, so
// two runs over the same snapshot produce byte-identical boards.

import { createHash } from 'node:crypto';

export type Protocol = {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
};

export type Snapshot = {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
};

export type FarmPlan = {
  capital_usd: number;
  holding_days: number;
  gas_usd: number;
  opportunity_cost_usd: number;
  active_minutes: number;
  total_cost_usd: number;
  capture_share: number;
  gross_expected_usd: number;
  net_expected_usd: number;
  net_per_active_hour_usd: number;
  break_even_bps: number;
  sensitivity: { capture_pct: number; gross_expected_usd: number; net_expected_usd: number }[];
};

export type BoardRow = {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  rank: number;
  implied_value_usd: number;
  peer_multiple: number;
  peer_count: number;
  peer_median_multiple: number | null;
  launch_probability: number;
  expected_value_usd: number;
  ev_rank: number;
  verdict: 'farm' | 'watch' | 'skip';
  farm: FarmPlan;
  farm_steps: string[];
};

export type Accounting = {
  total: number;
  ranked: number;
  ranked_watchlist: number;
  ranked_early: number;
  launched: number;
  launched_cex: number;
  shelved_unlaunched: number;
  shelved_excluded_category: number;
  shelved_version_pool: number;
  shelved_wrapped_staked: number;
  shelved_exchange_named: number;
};

export type ReadinessMetrics = {
  training_rows: number;
  launched_rows: number;
  unlaunched_rows: number;
  folds: number;
  auc: number;
  brier: number;
  brier_baseline: number;
  log_loss: number;
  accuracy: number;
};

// Categories whose TVL belongs to a product of some other asset or venue, not
// to a protocol that could still issue a first token of its own. A protocol in
// one of these is never ranked and never trains the readiness model.
const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIXES = [
  'Binance',
  'Coinbase',
  'Bybit',
  'Kraken',
  'Bitget',
  'OKX',
  'Bitfinex',
  'Gemini',
];

export function recordsToken(p: Protocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}

export type ShelveReason =
  | 'excluded_category'
  | 'version_pool'
  | 'wrapped_staked'
  | 'exchange_named'
  | null;

// Why a protocol is kept off the board, checked in a fixed order so the
// accounting buckets never double-count: category first (an exchange's own
// staking product is a category exclusion before it is an exchange name),
// then version pools, then wrapped/staked wording, then exchange prefixes.
export function shelveReason(p: Protocol): ShelveReason {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) {
    return 'excluded_category';
  }
  if (VERSION_SUFFIX.test(p.name)) return 'version_pool';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped_staked';
  if (EXCHANGE_PREFIXES.some((prefix) => p.name.startsWith(prefix))) {
    return 'exchange_named';
  }
  return null;
}

export function ageDays(p: Protocol, asOf: string): number | null {
  if (p.listed_at === null) return null;
  const listed = Date.parse(`${p.listed_at}T00:00:00Z`);
  const snapshotDay = Date.parse(`${asOf}T00:00:00Z`);
  return Math.round((snapshotDay - listed) / 86_400_000);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function roundTo(value: number, places: number): number {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
}

// Every protocol in the snapshot lands in exactly one bucket, so the counts
// reconcile to the snapshot size: ranked pre-token rows, protocols that
// already record a token, and unlaunched protocols shelved by the rules
// above. The dashboard shows this ledger so no protocol silently vanishes.
export function accounting(snapshot: Snapshot): Accounting {
  const watchlist = new Set(snapshot.watchlist);
  const counts: Accounting = {
    total: snapshot.protocols.length,
    ranked: 0,
    ranked_watchlist: 0,
    ranked_early: 0,
    launched: 0,
    launched_cex: 0,
    shelved_unlaunched: 0,
    shelved_excluded_category: 0,
    shelved_version_pool: 0,
    shelved_wrapped_staked: 0,
    shelved_exchange_named: 0,
  };
  for (const p of snapshot.protocols) {
    if (recordsToken(p)) {
      counts.launched += 1;
      if (p.category === 'CEX') counts.launched_cex += 1;
      continue;
    }
    const reason = shelveReason(p);
    if (reason === null) {
      counts.ranked += 1;
      if (watchlist.has(p.slug)) counts.ranked_watchlist += 1;
      else counts.ranked_early += 1;
    } else {
      counts.shelved_unlaunched += 1;
      if (reason === 'excluded_category') counts.shelved_excluded_category += 1;
      else if (reason === 'version_pool') counts.shelved_version_pool += 1;
      else if (reason === 'wrapped_staked') counts.shelved_wrapped_staked += 1;
      else counts.shelved_exchange_named += 1;
    }
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Implied value: what a token might be worth at the multiples launched peers
// in the same category actually trade at (market cap over TVL). Category
// medians rest on few peers, so each is shrunk toward the global median in
// log space with a prior weight of six pseudo-peers, then clamped to a sane
// band. A category with no priced peers simply takes the global median.
// ---------------------------------------------------------------------------

const MULTIPLE_PRIOR_WEIGHT = 6;
const MULTIPLE_FLOOR = 0.02;
const MULTIPLE_CEILING = 0.75;

export type PeerMultiples = {
  global_median: number;
  priced_peers: number;
  by_category: Map<string, { count: number; median: number; multiple: number }>;
};

export function peerMultiples(protocols: Protocol[]): PeerMultiples {
  const priced = protocols.filter(
    (p) => recordsToken(p) && shelveReason(p) === null && p.mcap_usd !== null && p.mcap_usd > 0,
  );
  const globalMedian = median(priced.map((p) => (p.mcap_usd as number) / p.tvl_usd));
  const grouped = new Map<string, number[]>();
  for (const p of priced) {
    const key = p.category ?? '(none)';
    const list = grouped.get(key) ?? [];
    list.push((p.mcap_usd as number) / p.tvl_usd);
    grouped.set(key, list);
  }
  const byCategory = new Map<string, { count: number; median: number; multiple: number }>();
  for (const [category, multiples] of grouped) {
    const categoryMedian = median(multiples);
    const shrunk = Math.exp(
      (multiples.length * Math.log(categoryMedian) +
        MULTIPLE_PRIOR_WEIGHT * Math.log(globalMedian)) /
        (multiples.length + MULTIPLE_PRIOR_WEIGHT),
    );
    byCategory.set(category, {
      count: multiples.length,
      median: categoryMedian,
      multiple: Math.min(MULTIPLE_CEILING, Math.max(MULTIPLE_FLOOR, shrunk)),
    });
  }
  return { global_median: globalMedian, priced_peers: priced.length, by_category: byCategory };
}

export function multipleFor(
  peers: PeerMultiples,
  category: string | null,
): { multiple: number; peer_count: number; peer_median: number | null } {
  const entry = peers.by_category.get(category ?? '(none)');
  if (!entry) {
    return { multiple: peers.global_median, peer_count: 0, peer_median: null };
  }
  return { multiple: entry.multiple, peer_count: entry.count, peer_median: entry.median };
}

// ---------------------------------------------------------------------------
// Launch readiness: a logistic regression trained on the snapshot itself.
// Positives are rankable protocols that already record a token; negatives are
// the ranked pre-token rows. Excluded categories, version pools and wrapped
// products never train, because their token status says nothing about a
// first launch. The score is a readiness similarity to protocols that have
// launched, not a promise that a token arrives or a date for it.
// ---------------------------------------------------------------------------

const CATEGORY_RATE_PRIOR = 4;
const L2_LAMBDA = 2;
const FOLDS = 5;

type TrainingRow = { protocol: Protocol; launched: 0 | 1 };

function trainingRows(snapshot: Snapshot): TrainingRow[] {
  return snapshot.protocols
    .filter((p) => shelveReason(p) === null)
    .map((p) => ({ protocol: p, launched: recordsToken(p) ? (1 as const) : (0 as const) }));
}

// Deterministic fold assignment from the slug alone, so cross-validation is
// reproducible run over run without a random seed to argue about.
function foldOf(slug: string): number {
  const digest = createHash('sha256').update(slug).digest();
  return digest.readUInt32BE(0) % FOLDS;
}

type FeatureContext = {
  category_rate: Map<string, number>;
  global_rate: number;
  median_age_days: number;
  median_change_7d: number;
};

// Category launch rates and imputation medians are computed from the rows
// handed in, so a cross-validation fold never sees its own held-out labels
// through a feature.
function featureContext(rows: TrainingRow[], asOf: string): FeatureContext {
  const totals = new Map<string, number>();
  const launched = new Map<string, number>();
  const ages: number[] = [];
  const changes: number[] = [];
  let launchedTotal = 0;
  for (const row of rows) {
    const key = row.protocol.category ?? '(none)';
    totals.set(key, (totals.get(key) ?? 0) + 1);
    launched.set(key, (launched.get(key) ?? 0) + row.launched);
    launchedTotal += row.launched;
    const age = ageDays(row.protocol, asOf);
    if (age !== null) ages.push(age);
    if (row.protocol.change_7d !== null) changes.push(row.protocol.change_7d);
  }
  const globalRate = launchedTotal / rows.length;
  const categoryRate = new Map<string, number>();
  for (const [key, total] of totals) {
    categoryRate.set(
      key,
      ((launched.get(key) ?? 0) + CATEGORY_RATE_PRIOR * globalRate) /
        (total + CATEGORY_RATE_PRIOR),
    );
  }
  return {
    category_rate: categoryRate,
    global_rate: globalRate,
    median_age_days: median(ages),
    median_change_7d: median(changes),
  };
}

function features(p: Protocol, asOf: string, ctx: FeatureContext): number[] {
  const age = ageDays(p, asOf);
  const change = p.change_7d ?? ctx.median_change_7d;
  return [
    Math.log10(p.tvl_usd),
    (age ?? ctx.median_age_days) / 365,
    Math.max(-100, Math.min(100, change)) / 100,
    Math.min(p.chains.length, 10),
    ctx.category_rate.get(p.category ?? '(none)') ?? ctx.global_rate,
    p.listed_at === null ? 1 : 0,
  ];
}

type LogisticModel = { weights: number[]; means: number[]; deviations: number[] };

function solveLinear(matrix: number[][], vector: number[]): number[] {
  const n = vector.length;
  const rows = matrix.map((row, i) => [...row, vector[i]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1) {
      if (Math.abs(rows[r][col]) > Math.abs(rows[pivot][col])) pivot = r;
    }
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    const divisor = rows[col][col];
    for (let j = col; j <= n; j += 1) rows[col][j] /= divisor;
    for (let r = 0; r < n; r += 1) {
      if (r === col || rows[r][col] === 0) continue;
      const factor = rows[r][col];
      for (let j = col; j <= n; j += 1) rows[r][j] -= factor * rows[col][j];
    }
  }
  return rows.map((row) => row[n]);
}

// Newton steps (IRLS) on standardized features with an L2 penalty on every
// weight except the intercept. Six features and a few hundred rows converge
// in a handful of iterations, exactly and deterministically.
function trainLogistic(samples: { x: number[]; y: 0 | 1 }[]): LogisticModel {
  const dims = samples[0].x.length;
  const means: number[] = [];
  const deviations: number[] = [];
  for (let j = 0; j < dims; j += 1) {
    const mean = samples.reduce((sum, s) => sum + s.x[j], 0) / samples.length;
    const variance =
      samples.reduce((sum, s) => sum + (s.x[j] - mean) ** 2, 0) / samples.length;
    means.push(mean);
    deviations.push(Math.sqrt(variance) || 1);
  }
  const design = samples.map((s) => [
    1,
    ...s.x.map((value, j) => (value - means[j]) / deviations[j]),
  ]);
  const positives = samples.reduce((sum, s) => sum + s.y, 0);
  const weights = new Array(dims + 1).fill(0);
  weights[0] = Math.log(positives / (samples.length - positives));
  for (let iteration = 0; iteration < 60; iteration += 1) {
    const gradient = new Array(dims + 1).fill(0);
    const hessian = Array.from({ length: dims + 1 }, () => new Array(dims + 1).fill(0));
    design.forEach((row, i) => {
      const score = row.reduce((sum, value, j) => sum + value * weights[j], 0);
      const probability = 1 / (1 + Math.exp(-score));
      const error = probability - samples[i].y;
      const curvature = Math.max(probability * (1 - probability), 1e-9);
      for (let j = 0; j <= dims; j += 1) {
        gradient[j] += error * row[j];
        for (let k = 0; k <= dims; k += 1) {
          hessian[j][k] += curvature * row[j] * row[k];
        }
      }
    });
    for (let j = 1; j <= dims; j += 1) {
      gradient[j] += L2_LAMBDA * weights[j];
      hessian[j][j] += L2_LAMBDA;
    }
    const step = solveLinear(hessian, gradient);
    for (let j = 0; j <= dims; j += 1) weights[j] -= step[j];
    if (Math.max(...step.map((value) => Math.abs(value))) < 1e-10) break;
  }
  return { weights, means, deviations };
}

function predict(model: LogisticModel, x: number[]): number {
  const score =
    model.weights[0] +
    x.reduce(
      (sum, value, j) =>
        sum + (model.weights[j + 1] * (value - model.means[j])) / model.deviations[j],
      0,
    );
  return 1 / (1 + Math.exp(-score));
}

function aucOf(scored: { probability: number; launched: 0 | 1 }[]): number {
  const sorted = [...scored].sort((a, b) => a.probability - b.probability);
  const ranks = new Array(sorted.length).fill(0);
  let i = 0;
  while (i < sorted.length) {
    let j = i;
    while (j < sorted.length && sorted[j].probability === sorted[i].probability) j += 1;
    for (let k = i; k < j; k += 1) ranks[k] = (i + 1 + j) / 2;
    i = j;
  }
  const positives = scored.reduce((sum, s) => sum + s.launched, 0);
  const negatives = scored.length - positives;
  const positiveRankSum = sorted.reduce(
    (sum, s, index) => sum + (s.launched === 1 ? ranks[index] : 0),
    0,
  );
  return (positiveRankSum - (positives * (positives + 1)) / 2) / (positives * negatives);
}

// Held-out metrics over all five folds: every training row is predicted by a
// model that never saw it, and the category-rate feature is rebuilt inside
// each fold, so the numbers below are honest out-of-sample estimates.
export function readinessCrossValidation(snapshot: Snapshot): ReadinessMetrics {
  const rows = trainingRows(snapshot);
  const heldOut: { probability: number; launched: 0 | 1 }[] = [];
  for (let fold = 0; fold < FOLDS; fold += 1) {
    const train = rows.filter((row) => foldOf(row.protocol.slug) !== fold);
    const test = rows.filter((row) => foldOf(row.protocol.slug) === fold);
    const ctx = featureContext(train, snapshot.as_of);
    const model = trainLogistic(
      train.map((row) => ({
        x: features(row.protocol, snapshot.as_of, ctx),
        y: row.launched,
      })),
    );
    for (const row of test) {
      heldOut.push({
        probability: predict(model, features(row.protocol, snapshot.as_of, ctx)),
        launched: row.launched,
      });
    }
  }
  const baseRate = heldOut.reduce((sum, s) => sum + s.launched, 0) / heldOut.length;
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  return {
    training_rows: rows.length,
    launched_rows: rows.filter((row) => row.launched === 1).length,
    unlaunched_rows: rows.filter((row) => row.launched === 0).length,
    folds: FOLDS,
    auc: roundTo(aucOf(heldOut), 4),
    brier: roundTo(mean(heldOut.map((s) => (s.probability - s.launched) ** 2)), 4),
    brier_baseline: roundTo(mean(heldOut.map((s) => (baseRate - s.launched) ** 2)), 4),
    log_loss: roundTo(
      mean(
        heldOut.map(
          (s) =>
            -(
              s.launched * Math.log(Math.max(s.probability, 1e-12)) +
              (1 - s.launched) * Math.log(Math.max(1 - s.probability, 1e-12))
            ),
        ),
      ),
      4,
    ),
    accuracy: roundTo(
      mean(heldOut.map((s) => ((s.probability >= 0.5) === (s.launched === 1) ? 1 : 0))),
      4,
    ),
  };
}

// Final readiness scores come from a model trained on every rankable row;
// the cross-validation above is what vouches for its quality.
export function readinessScores(snapshot: Snapshot): Map<string, number> {
  const rows = trainingRows(snapshot);
  const ctx = featureContext(rows, snapshot.as_of);
  const model = trainLogistic(
    rows.map((row) => ({
      x: features(row.protocol, snapshot.as_of, ctx),
      y: row.launched,
    })),
  );
  const scores = new Map<string, number>();
  for (const row of rows) {
    if (row.launched === 0) {
      scores.set(
        row.protocol.slug,
        predict(model, features(row.protocol, snapshot.as_of, ctx)),
      );
    }
  }
  return scores;
}

// ---------------------------------------------------------------------------
// Costed farm plans. Every plan locks a stated amount of capital for a stated
// holding period and pays for it three ways: gas, a 5%-a-year opportunity
// cost on the locked capital, and the reader's active minutes. Against those
// costs sits one explicit scenario: capturing 0.001% of the implied value,
// weighted by the readiness score. Sensitivity rows reprice the same plan at
// a tenth and at ten times that capture, and the break-even figure states
// the capture, in basis points of expected value, that just covers costs.
// ---------------------------------------------------------------------------

const OPPORTUNITY_RATE = 0.05;
const BASE_CAPTURE_SHARE = 0.00001; // 0.001% of implied value
const SENSITIVITY_CAPTURE_PCTS = [0.0001, 0.01];

function planCapital(tvlUsd: number): number {
  const scaled = Math.round((tvlUsd * 0.00001) / 50) * 50;
  return Math.min(10_000, Math.max(250, scaled));
}

export function farmPlan(
  p: Protocol,
  impliedUsd: number,
  readiness: number,
): FarmPlan {
  const capital = planCapital(p.tvl_usd);
  const holdingDays = Math.round(365 - 185 * readiness);
  const gas = 4 + 3 * Math.min(p.chains.length, 8);
  const activeMinutes =
    45 + 10 * Math.ceil(holdingDays / 30) + 5 * p.chains.length;
  const opportunity = (capital * OPPORTUNITY_RATE * holdingDays) / 365;
  const totalCost = gas + opportunity;
  const expectedValue = readiness * impliedUsd;
  const gross = expectedValue * BASE_CAPTURE_SHARE;
  const net = gross - totalCost;
  return {
    capital_usd: capital,
    holding_days: holdingDays,
    gas_usd: roundTo(gas, 2),
    opportunity_cost_usd: roundTo(opportunity, 2),
    active_minutes: activeMinutes,
    total_cost_usd: roundTo(totalCost, 2),
    capture_share: BASE_CAPTURE_SHARE,
    gross_expected_usd: roundTo(gross, 2),
    net_expected_usd: roundTo(net, 2),
    net_per_active_hour_usd: roundTo(net / (activeMinutes / 60), 2),
    break_even_bps: roundTo((totalCost / expectedValue) * 10_000, 4),
    sensitivity: SENSITIVITY_CAPTURE_PCTS.map((capturePct) => {
      const scenarioGross = expectedValue * (capturePct / 100);
      return {
        capture_pct: capturePct,
        gross_expected_usd: roundTo(scenarioGross, 2),
        net_expected_usd: roundTo(scenarioGross - totalCost, 2),
      };
    }),
  };
}

// The verdict is a rule over the costed plan, not a vibe: farm only when the
// base scenario pays for its costs and clears $3 per active hour; watch when
// a modestly better capture (break-even at or under 0.35 bps) or a readiness
// score of 0.40 keeps it interesting; skip the rest.
export function verdictFor(
  plan: FarmPlan,
  readiness: number,
): 'farm' | 'watch' | 'skip' {
  if (plan.net_expected_usd > 0 && plan.net_per_active_hour_usd >= 3) {
    return 'farm';
  }
  if (plan.break_even_bps <= 0.35 || readiness >= 0.4) return 'watch';
  return 'skip';
}

function money(value: number): string {
  if (Math.abs(value) >= 1_000_000) return `$${(value / 1_000_000).toFixed(1)}M`;
  if (Math.abs(value) >= 1_000) return `$${(value / 1_000).toFixed(1)}k`;
  return `$${value.toFixed(0)}`;
}

function signedMoney(value: number): string {
  return value < 0 ? `-${money(Math.abs(value))}` : money(value);
}

// Eight concrete steps per row, each carrying this protocol's own numbers so
// the plan can be checked against the row: position, route, cadence, costs,
// scenario, sensitivity, and a closing verdict step that states the rule.
export function farmSteps(row: {
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  implied_value_usd: number;
  launch_probability: number;
  expected_value_usd: number;
  verdict: 'farm' | 'watch' | 'skip';
  farm: FarmPlan;
}): string[] {
  const plan = row.farm;
  const chainText =
    row.chains.length > 0 ? row.chains.slice(0, 3).join(', ') : 'its home chain';
  const readinessPct = `${Math.round(row.launch_probability * 100)}%`;
  const low = plan.sensitivity[0];
  const high = plan.sensitivity[1];
  const verdictText =
    row.verdict === 'farm'
      ? `Verdict: farm it. The base scenario nets ${signedMoney(plan.net_expected_usd)} and pays ${signedMoney(plan.net_per_active_hour_usd)} per active hour, clearing both bars in the rule.`
      : row.verdict === 'watch'
        ? `Verdict: watch it. The base scenario nets ${signedMoney(plan.net_expected_usd)}, short of the farm bar, but a ${plan.break_even_bps.toFixed(2)} bps break-even or ${readinessPct} readiness keeps it on the list.`
        : `Verdict: skip it for now. The base scenario nets ${signedMoney(plan.net_expected_usd)} with a ${plan.break_even_bps.toFixed(2)} bps break-even, so the same capital and minutes earn more elsewhere on this board.`;
  return [
    `Confirm the premise before spending anything: ${row.name} records no token in the snapshot, so check its official channels for a points program, a testnet, or a governance forum, and treat silence as a reason to halve the position below.`,
    `Size the position at ${money(plan.capital_usd)} of locked capital, about 0.001% of its ${money(row.tvl_usd)} TVL, held for roughly ${plan.holding_days} days; that window matches a ${readinessPct} launch-readiness score rather than any promised launch date.`,
    `Enter through ${chainText} and use the product the way its ${row.category ?? 'core'} users do: deposit, trade, or provide liquidity in size, then leave the position in place instead of cycling it for cosmetic activity.`,
    `Stay visibly active on a monthly cadence for the whole ${plan.holding_days}-day hold: one real transaction or rebalance per month, budgeting ${plan.active_minutes} active minutes in total including setup and chain hops.`,
    `Budget the carry honestly: about ${money(plan.gas_usd)} of gas across ${row.chains.length} chain${row.chains.length === 1 ? '' : 's'} plus ${money(plan.opportunity_cost_usd)} of opportunity cost at 5% a year on the locked capital, ${money(plan.total_cost_usd)} all-in before any token exists.`,
    `Price the base scenario: capturing 0.001% of the ${money(row.implied_value_usd)} implied value, weighted by ${readinessPct} readiness, is worth ${money(plan.gross_expected_usd)} in expectation, or ${signedMoney(plan.net_expected_usd)} after the costs above.`,
    `Stress the capture share before committing: at 0.0001% the same plan nets ${signedMoney(low.net_expected_usd)}, at 0.01% it nets ${signedMoney(high.net_expected_usd)}, and it breaks even at a ${plan.break_even_bps.toFixed(2)} bps capture of expected value.`,
    `${verdictText} Revisit only when TVL, readiness, or an official announcement moves enough to change those numbers.`,
  ];
}

// ---------------------------------------------------------------------------
// The board: every rankable pre-token protocol, ranked by implied value,
// with readiness, expected value and its own rank, and the costed verdict.
// Ties break by TVL then slug so the order is stable byte for byte.
// ---------------------------------------------------------------------------

export function buildBoard(snapshot: Snapshot): BoardRow[] {
  const peers = peerMultiples(snapshot.protocols);
  const readiness = readinessScores(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const candidates = snapshot.protocols.filter(
    (p) => !recordsToken(p) && shelveReason(p) === null,
  );
  const rows: BoardRow[] = candidates.map((p) => {
    const { multiple, peer_count, peer_median } = multipleFor(peers, p.category);
    const implied = Math.max(1, Math.round(p.tvl_usd * multiple));
    const probability = readiness.get(p.slug) ?? 0;
    const expected = Math.round(probability * implied);
    const plan = farmPlan(p, implied, probability);
    const verdict = verdictFor(plan, probability);
    const partial = {
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      implied_value_usd: implied,
      launch_probability: roundTo(probability, 4),
      expected_value_usd: expected,
      verdict,
      farm: plan,
    };
    return {
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      age_days: ageDays(p, snapshot.as_of),
      watchlist: watchlist.has(p.slug),
      rank: 0,
      implied_value_usd: implied,
      peer_multiple: roundTo(multiple, 10),
      peer_count,
      peer_median_multiple:
        peer_median === null ? null : roundTo(peer_median, 6),
      launch_probability: roundTo(probability, 4),
      expected_value_usd: expected,
      ev_rank: 0,
      verdict,
      farm: plan,
      farm_steps: farmSteps(partial),
    };
  });
  rows.sort(
    (a, b) =>
      b.implied_value_usd - a.implied_value_usd ||
      b.tvl_usd - a.tvl_usd ||
      a.slug.localeCompare(b.slug),
  );
  rows.forEach((row, index) => {
    row.rank = index + 1;
  });
  [...rows]
    .sort(
      (a, b) =>
        b.expected_value_usd - a.expected_value_usd ||
        b.implied_value_usd - a.implied_value_usd ||
        a.slug.localeCompare(b.slug),
    )
    .forEach((row, index) => {
      row.ev_rank = index + 1;
    });
  return rows;
}
