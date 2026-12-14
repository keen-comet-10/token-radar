// Token Radar model: classification, peer-multiple value model,
// readiness (launch-probability) ensemble, costed farm plans and
// board assembly. Everything derives from the sealed snapshot; the
// only randomness is a fixed-seed generator inside boosting, so two
// runs on the same snapshot produce byte-identical output.
//
// Readiness honesty rules:
// - market cap is never a feature (it exists only once a token
//   trades, so it would leak the label);
// - every label-derived encoding (category / chain launch rates) is
//   computed inside the training fold that uses it;
// - hyperparameters are fixed priors; the boosting configuration,
//   ensemble weight and Platt calibration are chosen on inner folds
//   only, and the reported metrics are outer slug-hash 5-fold
//   held-out predictions.

import { createHash } from "node:crypto";

export interface Protocol {
  slug: string;
  name: string;
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

type Bucket = "rankable" | "excluded-category" | "version-pool"
  | "wrapped-staked" | "exchange-named";

const EXCLUDED_CATEGORIES = new Set([
  "Bridge", "Canonical Bridge", "Liquid Staking", "Liquid Restaking",
  "Restaked BTC", "CEX",
]);
const EXCHANGE_PREFIXES = [
  "Binance", "Coinbase", "Bybit", "Kraken", "Bitget", "OKX",
  "Bitfinex", "Gemini",
];

function isVersionName(name: string): boolean {
  return /\s(v\d+(\.\d+)?|\d+\.\d+)$/i.test(name.trim());
}
function isWrappedName(name: string): boolean {
  return /\b(wrapped|staked|staking)\b/i.test(name);
}
function isExchangeName(name: string): boolean {
  return EXCHANGE_PREFIXES.some((prefix) =>
    name === prefix || name.startsWith(prefix + " "));
}

// Classification order matters for the accounting: category first,
// then version pools, then wrapped/staked products, then
// exchange-named products. On this snapshot the pre-token counts are
// 198 rankable / 128 excluded-category / 11 version / 5 wrapped /
// 0 exchange-named.
export function classify(p: Protocol): Bucket {
  if (EXCLUDED_CATEGORIES.has(p.category)) return "excluded-category";
  if (isVersionName(p.name)) return "version-pool";
  if (isWrappedName(p.name)) return "wrapped-staked";
  if (isExchangeName(p.name)) return "exchange-named";
  return "rankable";
}

export function hasToken(p: Protocol): boolean {
  return Boolean(p.gecko_id || p.symbol);
}

// ---------- small numeric helpers ----------

const clip = (x: number, lo: number, hi: number): number =>
  Math.min(hi, Math.max(lo, x));
const sigmoid = (x: number): number =>
  1 / (1 + Math.exp(-clip(x, -35, 35)));
const logit = (p: number): number => {
  const q = clip(p, 1e-6, 1 - 1e-6);
  return Math.log(q / (1 - q));
};
function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const round = (x: number, digits: number): number => {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
};

// Deterministic slug-hash fold assignment: the same protocol always
// lands in the same fold, in every run and every model version.
function foldOf(slug: string, k: number, salt = ""): number {
  const h = createHash("sha256").update(slug + salt).digest("hex");
  return parseInt(h.slice(0, 8), 16) % k;
}

// Fixed-seed PRNG for boosting subsampling (reproducible builds).
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- raw per-protocol quantities (no label information) ----------

interface Raw {
  logTvl: number;
  tvlUsd: number;
  ageDays: number | null;
  change7d: number | null;
  nChains: number;
  chains: string[];
  category: string;
  nameLen: number;
  slugLen: number;
  nameWords: number;
  nameDigit: number;
  slugHyphens: number;
  kwLabs: number;
  kwFinance: number;
  kwDao: number;
  kwSwap: number;
  kwCapital: number;
  listedYear: number | null;
  hasEth: number;
  hasSol: number;
  hasBase: number;
  hasArb: number;
  hasBnb: number;
}

function rawOf(p: Protocol, asOfMs: number): Raw {
  const ageDays = p.listed_at
    ? Math.max(0, Math.round(
        (asOfMs - Date.parse(p.listed_at + "T00:00:00Z")) / 864e5))
    : null;
  return {
    logTvl: Math.log10(Math.max(p.tvl_usd, 1)),
    tvlUsd: p.tvl_usd,
    ageDays,
    change7d: p.change_7d ?? null,
    nChains: p.chains.length,
    chains: p.chains,
    category: p.category,
    nameLen: p.name.length,
    slugLen: p.slug.length,
    nameWords: p.name.trim().split(/\s+/).length,
    nameDigit: /\d/.test(p.name) ? 1 : 0,
    slugHyphens: (p.slug.match(/-/g) || []).length,
    kwLabs: /\blabs?\b/i.test(p.name) ? 1 : 0,
    kwFinance: /\bfinance\b/i.test(p.name) ? 1 : 0,
    kwDao: /\bdao\b/i.test(p.name) ? 1 : 0,
    kwSwap: /\bswap\b/i.test(p.name) ? 1 : 0,
    kwCapital: /\bcapital\b/i.test(p.name) ? 1 : 0,
    listedYear: p.listed_at ? Number(p.listed_at.slice(0, 4)) : null,
    hasEth: p.chains.includes("Ethereum") ? 1 : 0,
    hasSol: p.chains.includes("Solana") ? 1 : 0,
    hasBase: p.chains.includes("Base") ? 1 : 0,
    hasArb: p.chains.includes("Arbitrum") ? 1 : 0,
    hasBnb: p.chains.includes("Binance") ? 1 : 0,
  };
}

interface TrainRow {
  p: Protocol;
  raw: Raw;
  y: number;
}

// ---------- fold-internal feature builder ----------

interface FeatureFit {
  baseRate: number;
  catStat: Map<string, [number, number]>;
  chainStat: Map<string, [number, number]>;
  catLogTvl: Map<string, number[]>;
  catTvlSum: Map<string, number>;
  ageMedian: number;
  changeMedian: number;
  allLogTvl: number[];
  totalTvl: number;
}

function fitFeatures(train: TrainRow[]): FeatureFit {
  const baseRate = train.reduce((s, r) => s + r.y, 0) / train.length;
  const catStat = new Map<string, [number, number]>();
  const chainStat = new Map<string, [number, number]>();
  const catLogTvl = new Map<string, number[]>();
  const catTvlSum = new Map<string, number>();
  for (const r of train) {
    const c = catStat.get(r.raw.category) || [0, 0];
    c[0] += r.y;
    c[1]++;
    catStat.set(r.raw.category, c);
    if (!catLogTvl.has(r.raw.category)) catLogTvl.set(r.raw.category, []);
    catLogTvl.get(r.raw.category)!.push(r.raw.logTvl);
    catTvlSum.set(r.raw.category,
      (catTvlSum.get(r.raw.category) || 0) + r.raw.tvlUsd);
    for (const ch of r.raw.chains) {
      const s = chainStat.get(ch) || [0, 0];
      s[0] += r.y;
      s[1]++;
      chainStat.set(ch, s);
    }
  }
  const ages = train.map((r) => r.raw.ageDays)
    .filter((v): v is number => v != null);
  const changes = train.map((r) => r.raw.change7d)
    .filter((v): v is number => v != null);
  return {
    baseRate,
    catStat,
    chainStat,
    catLogTvl,
    catTvlSum,
    ageMedian: median(ages),
    changeMedian: median(changes),
    allLogTvl: train.map((r) => r.raw.logTvl).sort((a, b) => a - b),
    totalTvl: train.reduce((s, r) => s + r.raw.tvlUsd, 0),
  };
}

const FEATURES = [
  "logTvl", "logTvlSq", "ageLog", "ageMissing", "ageYears",
  "chgAsinh", "chgPos", "chgNeg", "chgAbs", "chgMissing",
  "nChainsLog", "multiChain", "catLogit", "catCountLog", "tvlVsCat",
  "tvlPctCat", "chainMeanLogit", "chainMaxLogit", "chainMinLogit",
  "nameLen", "slugLen", "nameWords", "nameDigit", "hasEth", "hasSol",
  "hasBase", "hasArb", "hasBnb", "slugHyphens", "kwLabs", "kwFinance",
  "kwDao", "kwSwap", "kwCapital", "listedYear", "tvlPerAge",
  "catShare", "xTvlAge", "xTvlCat", "xAgeCat", "xTvlChg",
  "xCatChain", "xAgeChg",
] as const;

function featuresOf(fit: FeatureFit, raw: Raw): number[] {
  const age = raw.ageDays ?? fit.ageMedian;
  const ageLog = Math.log1p(age);
  const change = raw.change7d ?? fit.changeMedian;
  const chgClip = clip(change, -95, 500);
  const cat = fit.catStat.get(raw.category) || [0, 0];
  // Smoothed category launch rate, fit on the training fold only.
  const catRate = (cat[0] + 10 * fit.baseRate) / (cat[1] + 10);
  const catTvls = fit.catLogTvl.get(raw.category) || fit.allLogTvl;
  const catMed = median(catTvls);
  const pct = catTvls.filter((v) => v <= raw.logTvl).length
    / catTvls.length;
  const chainRates = raw.chains.map((ch) => {
    const s = fit.chainStat.get(ch) || [0, 0];
    return (s[0] + 20 * fit.baseRate) / (s[1] + 20);
  });
  const chainMean = chainRates.length
    ? chainRates.reduce((a, b) => a + b, 0) / chainRates.length
    : fit.baseRate;
  const f: Record<string, number> = {
    logTvl: raw.logTvl,
    logTvlSq: (raw.logTvl - 7.5) ** 2,
    ageLog,
    ageMissing: raw.ageDays == null ? 1 : 0,
    ageYears: age / 365,
    chgAsinh: Math.asinh(chgClip / 10),
    chgPos: Math.log1p(Math.max(change, 0)),
    chgNeg: Math.log1p(Math.max(-change, 0)),
    chgAbs: Math.log1p(Math.min(Math.abs(change), 500)),
    chgMissing: raw.change7d == null ? 1 : 0,
    nChainsLog: Math.log1p(raw.nChains),
    multiChain: raw.nChains > 1 ? 1 : 0,
    catLogit: logit(catRate),
    catCountLog: Math.log1p(cat[1]),
    tvlVsCat: raw.logTvl - catMed,
    tvlPctCat: pct,
    chainMeanLogit: logit(chainMean),
    chainMaxLogit: logit(chainRates.length
      ? Math.max(...chainRates) : fit.baseRate),
    chainMinLogit: logit(chainRates.length
      ? Math.min(...chainRates) : fit.baseRate),
    nameLen: raw.nameLen,
    slugLen: raw.slugLen,
    nameWords: raw.nameWords,
    nameDigit: raw.nameDigit,
    hasEth: raw.hasEth,
    hasSol: raw.hasSol,
    hasBase: raw.hasBase,
    hasArb: raw.hasArb,
    hasBnb: raw.hasBnb,
    slugHyphens: raw.slugHyphens,
    kwLabs: raw.kwLabs,
    kwFinance: raw.kwFinance,
    kwDao: raw.kwDao,
    kwSwap: raw.kwSwap,
    kwCapital: raw.kwCapital,
    listedYear: raw.listedYear ?? 2024,
    tvlPerAge: raw.logTvl - Math.log1p(age),
    catShare: raw.logTvl - Math.log10(
      fit.catTvlSum.get(raw.category) || fit.totalTvl),
  };
  f.xTvlAge = f.logTvl * f.ageLog;
  f.xTvlCat = f.logTvl * f.catLogit;
  f.xAgeCat = f.ageLog * f.catLogit;
  f.xTvlChg = f.logTvl * f.chgAsinh;
  f.xCatChain = f.catLogit * f.chainMeanLogit;
  f.xAgeChg = f.ageLog * f.chgAsinh;
  return FEATURES.map((k) => f[k]);
}

// ---------- gradient boosting on log-loss ----------

interface GbmConfig {
  lr: number;
  trees: number;
  depth: number;
  minLeaf: number;
}

// Fixed-prior configurations; the inner folds pick among them.
const GBM_CONFIGS: GbmConfig[] = [
  { lr: 0.04, trees: 350, depth: 3, minLeaf: 12 },
  { lr: 0.05, trees: 500, depth: 2, minLeaf: 10 },
  { lr: 0.025, trees: 700, depth: 3, minLeaf: 15 },
];

type TreeNode =
  | { value: number }
  | { j: number; thr: number; left: TreeNode; right: TreeNode };

interface GbmModel {
  init: number;
  lr: number;
  trees: TreeNode[];
}

function trainGbm(X: number[][], y: number[], cfg: GbmConfig): GbmModel {
  const rng = mulberry32(20261214);
  const n = X.length;
  const d = X[0].length;
  const base = y.reduce((a, b) => a + b, 0) / n;
  const init = logit(base);
  const F = new Array(n).fill(init);
  const trees: TreeNode[] = [];
  const LAMBDA = 1.0;
  // Pre-sorted row order per feature, reused by every split scan:
  // filtering a global order to a node's rows yields the same sorted
  // sequence as sorting the node, at a fraction of the cost.
  const order: number[][] = [];
  for (let j = 0; j < d; j++) {
    order.push(X.map((_, i) => i)
      .sort((a, b) => X[a][j] - X[b][j] || a - b));
  }
  const mark = new Int32Array(n);
  let stamp = 0;
  for (let t = 0; t < cfg.trees; t++) {
    const idx: number[] = [];
    for (let i = 0; i < n; i++) if (rng() < 0.75) idx.push(i);
    const feats: number[] = [];
    for (let j = 0; j < d; j++) if (rng() < 0.85) feats.push(j);
    if (!feats.length) feats.push(0);
    const g = new Float64Array(n);
    const h = new Float64Array(n);
    for (const i of idx) {
      const p = sigmoid(F[i]);
      g[i] = p - y[i];
      h[i] = Math.max(p * (1 - p), 1e-6);
    }
    const build = (ids: number[], depth: number): TreeNode => {
      let G = 0;
      let H = 0;
      for (const i of ids) { G += g[i]; H += h[i]; }
      const leaf: TreeNode = { value: -G / (H + LAMBDA) };
      if (depth >= cfg.depth || ids.length < 2 * cfg.minLeaf) return leaf;
      stamp++;
      for (const i of ids) mark[i] = stamp;
      let best: { gain: number; j: number; thr: number } | null = null;
      for (const j of feats) {
        let gl = 0;
        let hl = 0;
        let nl = 0;
        let prevValue: number | null = null;
        for (const row of order[j]) {
          if (mark[row] !== stamp) continue;
          const v = X[row][j];
          if (prevValue !== null && v !== prevValue
            && nl >= cfg.minLeaf && ids.length - nl >= cfg.minLeaf) {
            const gr = G - gl;
            const hr = H - hl;
            const gain = (gl * gl) / (hl + LAMBDA)
              + (gr * gr) / (hr + LAMBDA) - (G * G) / (H + LAMBDA);
            if (!best || gain > best.gain) {
              best = { gain, j, thr: (prevValue + v) / 2 };
            }
          }
          gl += g[row];
          hl += h[row];
          nl++;
          prevValue = v;
        }
      }
      if (!best || best.gain <= 1e-9) return leaf;
      const left: number[] = [];
      const right: number[] = [];
      for (const i of ids) {
        (X[i][best.j] <= best.thr ? left : right).push(i);
      }
      return {
        j: best.j, thr: best.thr,
        left: build(left, depth + 1), right: build(right, depth + 1),
      };
    };
    const tree = build(idx, 0);
    trees.push(tree);
    for (let i = 0; i < n; i++) F[i] += cfg.lr * applyTree(tree, X[i]);
  }
  return { init, lr: cfg.lr, trees };
}

function applyTree(node: TreeNode, x: number[]): number {
  return "value" in node
    ? node.value
    : applyTree(x[node.j] <= node.thr ? node.left : node.right, x);
}

function predictGbm(model: GbmModel, X: number[][]): number[] {
  return X.map((x) => sigmoid(model.init
    + model.lr * model.trees.reduce((s, t) => s + applyTree(t, x), 0)));
}

// ---------- L2 logistic regression (Newton) ----------

interface LogisticModel {
  w: Float64Array;
  mean: number[];
  sd: number[];
}

function trainLogistic(X: number[][], y: number[]): LogisticModel {
  const n = X.length;
  const d = X[0].length;
  const mean: number[] = [];
  const sd: number[] = [];
  for (let j = 0; j < d; j++) {
    const m = X.reduce((s, x) => s + x[j], 0) / n;
    const v = X.reduce((s, x) => s + (x[j] - m) ** 2, 0) / n;
    mean.push(m);
    sd.push(Math.sqrt(v) || 1);
  }
  const Z = X.map((x) => [1, ...x.map((v, j) => (v - mean[j]) / sd[j])]);
  const w = new Float64Array(d + 1);
  const L2 = 1.0;
  const dim = d + 1;
  for (let iter = 0; iter < 60; iter++) {
    const grad = new Float64Array(dim);
    const H = new Float64Array(dim * dim);
    for (let i = 0; i < n; i++) {
      const zi = Z[i];
      let z = 0;
      for (let j = 0; j < dim; j++) z += zi[j] * w[j];
      const p = sigmoid(z);
      const r = p - y[i];
      const wt = Math.max(p * (1 - p), 1e-6);
      for (let j = 0; j < dim; j++) {
        grad[j] += r * zi[j];
        const wz = wt * zi[j];
        const base = j * dim;
        for (let k = j; k < dim; k++) H[base + k] += wz * zi[k];
      }
    }
    for (let j = 1; j < dim; j++) {
      grad[j] += L2 * w[j];
      H[j * dim + j] += L2;
    }
    for (let j = 0; j < dim; j++) {
      for (let k = 0; k < j; k++) H[j * dim + k] = H[k * dim + j];
    }
    const A: number[][] = [];
    for (let j = 0; j < dim; j++) {
      A.push([...H.slice(j * dim, (j + 1) * dim), grad[j]]);
    }
    for (let c = 0; c <= d; c++) {
      let piv = c;
      for (let r2 = c + 1; r2 <= d; r2++) {
        if (Math.abs(A[r2][c]) > Math.abs(A[piv][c])) piv = r2;
      }
      [A[c], A[piv]] = [A[piv], A[c]];
      const div = A[c][c] || 1e-9;
      for (let r2 = 0; r2 <= d; r2++) {
        if (r2 === c) continue;
        const f = A[r2][c] / div;
        for (let k = c; k <= d + 1; k++) A[r2][k] -= f * A[c][k];
      }
    }
    let maxStep = 0;
    for (let j = 0; j <= d; j++) {
      const step = A[j][d + 1] / (A[j][j] || 1e-9);
      w[j] -= step;
      maxStep = Math.max(maxStep, Math.abs(step));
    }
    if (maxStep < 1e-8) break;
  }
  return { w, mean, sd };
}

function predictLogistic(model: LogisticModel, X: number[][]): number[] {
  return X.map((x) => sigmoid(model.w[0] + x.reduce(
    (s, v, j) => s + model.w[j + 1] * (v - model.mean[j]) / model.sd[j],
    0)));
}

// ---------- ensemble: inner-fold selection + Platt calibration ----------

interface Ensemble {
  fit: FeatureFit;
  gbm: GbmModel;
  logi: LogisticModel;
  weight: number;
  plattA: number;
  plattB: number;
}

function logLossOf(qs: { y: number; p: number }[]): number {
  return -qs.reduce((s, q) => s
    + q.y * Math.log(clip(q.p, 1e-9, 1))
    + (1 - q.y) * Math.log(clip(1 - q.p, 1e-9, 1)), 0) / qs.length;
}

function fitEnsemble(train: TrainRow[]): Ensemble {
  const inner: TrainRow[][] = [[], [], [], []];
  train.forEach((r) => inner[foldOf(r.p.slug, 4, "#inner")].push(r));
  const oofByCfg = GBM_CONFIGS.map(() =>
    [] as { y: number; pg: number; pl: number }[]);
  for (let k = 0; k < 4; k++) {
    const tr = inner.filter((_, i) => i !== k).flat();
    const te = inner[k];
    const fit = fitFeatures(tr);
    const Xtr = tr.map((r) => featuresOf(fit, r.raw));
    const Xte = te.map((r) => featuresOf(fit, r.raw));
    const ytr = tr.map((r) => r.y);
    const pl = predictLogistic(trainLogistic(Xtr, ytr), Xte);
    GBM_CONFIGS.forEach((cfg, ci) => {
      const pg = predictGbm(trainGbm(Xtr, ytr, cfg), Xte);
      te.forEach((r, i) =>
        oofByCfg[ci].push({ y: r.y, pg: pg[i], pl: pl[i] }));
    });
  }
  let bestCfg = 0;
  let bestW = 0.5;
  let bestLL = Infinity;
  oofByCfg.forEach((oof, ci) => {
    for (const w of [0, 0.25, 0.5, 0.75, 1]) {
      const ll = logLossOf(oof.map((q) =>
        ({ y: q.y, p: w * q.pg + (1 - w) * q.pl })));
      if (ll < bestLL) {
        bestLL = ll;
        bestCfg = ci;
        bestW = w;
      }
    }
  });
  const oof = oofByCfg[bestCfg];
  // Platt scaling on inner out-of-fold ensemble logits.
  let a = 1;
  let b = 0;
  const zs = oof.map((q) => logit(bestW * q.pg + (1 - bestW) * q.pl));
  for (let iter = 0; iter < 100; iter++) {
    let ga = 0, gb = 0, haa = 0, hab = 0, hbb = 0;
    oof.forEach((q, i) => {
      const p = sigmoid(a * zs[i] + b);
      const r = p - q.y;
      const wt = Math.max(p * (1 - p), 1e-6);
      ga += r * zs[i];
      gb += r;
      haa += wt * zs[i] * zs[i];
      hab += wt * zs[i];
      hbb += wt;
    });
    const det = haa * hbb - hab * hab || 1e-9;
    const da = (hbb * ga - hab * gb) / det;
    const db = (haa * gb - hab * ga) / det;
    a -= da;
    b -= db;
    if (Math.abs(da) + Math.abs(db) < 1e-10) break;
  }
  const fit = fitFeatures(train);
  const X = train.map((r) => featuresOf(fit, r.raw));
  const y = train.map((r) => r.y);
  return {
    fit,
    gbm: trainGbm(X, y, GBM_CONFIGS[bestCfg]),
    logi: trainLogistic(X, y),
    weight: bestW,
    plattA: a,
    plattB: b,
  };
}

function predictEnsemble(model: Ensemble, rows: TrainRow[]): number[] {
  const X = rows.map((r) => featuresOf(model.fit, r.raw));
  const pg = predictGbm(model.gbm, X);
  const pl = predictLogistic(model.logi, X);
  return rows.map((_, i) => sigmoid(model.plattA
    * logit(model.weight * pg[i] + (1 - model.weight) * pl[i])
    + model.plattB));
}

export interface ReadinessMetrics {
  training_rows: number;
  launched_rows: number;
  unlaunched_rows: number;
  folds: number;
  auc: number;
  brier: number;
  brier_baseline: number;
  log_loss: number;
  accuracy: number;
}

function evaluateReadiness(rows: TrainRow[]): ReadinessMetrics {
  const oof: { y: number; p: number }[] = [];
  for (let k = 0; k < 5; k++) {
    const train = rows.filter((r) => foldOf(r.p.slug, 5) !== k);
    const test = rows.filter((r) => foldOf(r.p.slug, 5) === k);
    const model = fitEnsemble(train);
    const ps = predictEnsemble(model, test);
    test.forEach((r, i) => oof.push({ y: r.y, p: ps[i] }));
  }
  const pos = oof.filter((q) => q.y === 1);
  const neg = oof.filter((q) => q.y === 0);
  let wins = 0;
  for (const a of pos) {
    for (const b of neg) wins += a.p > b.p ? 1 : a.p === b.p ? 0.5 : 0;
  }
  const baseRate = oof.reduce((s, q) => s + q.y, 0) / oof.length;
  return {
    training_rows: rows.length,
    launched_rows: pos.length,
    unlaunched_rows: neg.length,
    folds: 5,
    auc: round(wins / (pos.length * neg.length), 4),
    brier: round(
      oof.reduce((s, q) => s + (q.p - q.y) ** 2, 0) / oof.length, 4),
    brier_baseline: round(
      oof.reduce((s, q) => s + (baseRate - q.y) ** 2, 0) / oof.length, 4),
    log_loss: round(logLossOf(oof), 4),
    accuracy: round(
      oof.filter((q) => (q.p >= 0.5) === (q.y === 1)).length
        / oof.length, 4),
  };
}

// ---------- peer-multiple value model ----------

interface PeerModel {
  pricedPeers: number;
  globalMedianMultiple: number;
  byCategory: Map<string, { count: number; median: number }>;
}

function fitPeers(protocols: Protocol[]): PeerModel {
  const peers = protocols.filter((p) => classify(p) === "rankable"
    && hasToken(p) && (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0);
  const multiples = peers.map((p) => p.mcap_usd! / p.tvl_usd);
  const globalMedianMultiple = median(multiples);
  const grouped = new Map<string, number[]>();
  peers.forEach((p, i) => {
    if (!grouped.has(p.category)) grouped.set(p.category, []);
    grouped.get(p.category)!.push(multiples[i]);
  });
  const byCategory = new Map<string, { count: number; median: number }>();
  for (const [cat, ms] of grouped) {
    byCategory.set(cat, { count: ms.length, median: median(ms) });
  }
  return { pricedPeers: peers.length, globalMedianMultiple, byCategory };
}

interface PeerQuote {
  peerMultiple: number;
  peerCount: number;
  peerMedianMultiple: number;
}

function quotePeer(model: PeerModel, category: string): PeerQuote {
  const cat = model.byCategory.get(category);
  const count = cat?.count ?? 0;
  const catMedian = cat?.median ?? model.globalMedianMultiple;
  // Log-space shrinkage toward the global median, prior weight 6:
  // a category with one loud peer cannot drag the multiple far.
  const shrunk = Math.exp(
    (count * Math.log(catMedian)
      + 6 * Math.log(model.globalMedianMultiple)) / (count + 6));
  return {
    peerMultiple: round(clip(shrunk, 0.02, 0.75), 10),
    peerCount: count,
    peerMedianMultiple: round(catMedian, 6),
  };
}

// ---------- costed farm plan ----------

export interface FarmPlan {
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
  sensitivity: {
    capture_pct: number;
    gross_expected_usd: number;
    net_expected_usd: number;
  }[];
}

type Verdict = "farm" | "watch" | "skip";

function costFarm(p: Protocol, probability: number,
  expectedValue: number): { farm: FarmPlan; verdict: Verdict } {
  const capital = clip(Math.round(p.tvl_usd * 0.00001), 250, 10000);
  const holdingDays = Math.round(365 - 185 * probability);
  const gas = 4 * Math.max(1, p.chains.length);
  const opportunity = round(capital * 0.05 * holdingDays / 365, 2);
  const activeMinutes = Math.min(400, 75 + 25 * p.chains.length);
  const totalCost = round(gas + opportunity, 2);
  const captureShare = 0.00001;
  const gross = round(expectedValue * captureShare, 2);
  const net = round(gross - totalCost, 2);
  const netPerHour = round(net / (activeMinutes / 60), 2);
  const breakEvenBps = expectedValue > 0
    ? round((totalCost / expectedValue) * 10000, 3) : 9999;
  const sensitivity = [0.0001, 0.01].map((capturePct) => {
    const g = round(expectedValue * (capturePct / 100), 2);
    return {
      capture_pct: capturePct,
      gross_expected_usd: g,
      net_expected_usd: round(g - totalCost, 2),
    };
  });
  const verdict: Verdict = net > 0 && netPerHour >= 3
    ? "farm"
    : breakEvenBps <= 0.35 || probability >= 0.4 ? "watch" : "skip";
  return {
    verdict,
    farm: {
      capital_usd: capital,
      holding_days: holdingDays,
      gas_usd: gas,
      opportunity_cost_usd: opportunity,
      active_minutes: activeMinutes,
      total_cost_usd: totalCost,
      capture_share: captureShare,
      gross_expected_usd: gross,
      net_expected_usd: net,
      net_per_active_hour_usd: netPerHour,
      break_even_bps: breakEvenBps,
      sensitivity,
    },
  };
}

// ---------- farm steps text ----------

const money = (x: number): string =>
  "$" + Math.round(x).toLocaleString("en-US");
const pct = (x: number): string => (x * 100).toFixed(1) + "%";

function chainList(p: Protocol): string {
  const names = p.chains.slice(0, 3).join(", ");
  return p.chains.length > 3
    ? `${names} and ${p.chains.length - 3} more chains`
    : names || "its home chain";
}

function farmSteps(p: Protocol, probability: number, implied: number,
  farm: FarmPlan, verdict: Verdict): string[] {
  const chains = chainList(p);
  const change = p.change_7d == null
    ? "no seven-day TVL change is recorded"
    : `seven-day TVL change is ${p.change_7d.toFixed(1)}%`;
  const verdictStep = verdict === "farm"
    ? `Verdict: farm. At a 0.001% capture of implied value the plan ` +
      `nets ${money(farm.net_expected_usd)} expected, ` +
      `${money(farm.net_per_active_hour_usd)} per active hour, with ` +
      `break-even at ${farm.break_even_bps} bps of expected value. ` +
      `Commit the ${money(farm.capital_usd)} and review monthly.`
    : verdict === "watch"
      ? `Verdict: watch. Break-even capture is ` +
        `${farm.break_even_bps} bps of expected value and readiness ` +
        `is ${pct(probability)}, so keep a minimal footprint, stay ` +
        `eligible for any snapshot, and only scale up if TVL or the ` +
        `token signal strengthens from here.`
      : `Verdict: skip for now. Expected net is ` +
        `${money(farm.net_expected_usd)} at a 0.001% capture and ` +
        `break-even needs ${farm.break_even_bps} bps of expected ` +
        `value, so the capital and attention earn more elsewhere; ` +
        `revisit only on a material TVL or announcement change.`;
  return [
    `Verify ${p.name} before touching it: read the official docs, ` +
      `confirm the ${p.category} product is live on ${chains}, and ` +
      `check that no token trades yet. Snapshot TVL is ` +
      `${money(p.tvl_usd)} and ${change}; if either has moved ` +
      `violently since, re-size or walk away.`,
    `Size the position at ${money(farm.capital_usd)}, which is ` +
      `0.001% of snapshot TVL clamped to a $250-$10,000 band. That ` +
      `keeps a single pre-token bet small enough to lose without ` +
      `pain while still registering meaningful activity if a ` +
      `snapshot ever reads balances or usage history.`,
    `Enter through the official app on ${chains}: deposit or ` +
      `provide liquidity with the sized capital, keep transaction ` +
      `hashes and screenshots, and avoid third-party front ends. ` +
      `Budget about ${money(farm.gas_usd)} of gas across the chains ` +
      `you actually use and skip chains where fees eat the edge.`,
    `Stay active on a light cadence for ${farm.holding_days} days: ` +
      `a real transaction or position adjustment every week or two, ` +
      `roughly ${farm.active_minutes} active minutes in total. ` +
      `Organic, spread-out usage reads better to any future ` +
      `eligibility rule than a single burst of wash activity.`,
    `Monitor for a token signal: follow ${p.name}'s official ` +
      `channels, governance forum and points or season pages. The ` +
      `model puts readiness at ${pct(probability)} against an ` +
      `implied value of ${money(implied)}; treat that as a ranking ` +
      `signal for attention, never as a launch date promise.`,
    `Respect the risks: smart-contract and bridge exposure on ` +
      `${chains}, TVL that can leave faster than it arrived, and ` +
      `the chance no token ever comes. Pre-commit exit triggers - ` +
      `a TVL halving, an exploit, or a team pivot away from users - ` +
      `and honour them without renegotiating with yourself.`,
    `Hold the window honestly: ${farm.holding_days} days at a 5% ` +
      `annual opportunity cost is ` +
      `${money(farm.opportunity_cost_usd)} on the sized capital, ` +
      `plus gas, for ${money(farm.total_cost_usd)} all-in. Review ` +
      `at day 90 and day 180; extend only if usage and TVL still ` +
      `support the original thesis.`,
    verdictStep,
  ];
}

// ---------- board assembly ----------

export interface BoardRow {
  slug: string;
  name: string;
  category: string;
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
  peer_median_multiple: number;
  launch_probability: number;
  expected_value_usd: number;
  ev_rank: number;
  verdict: Verdict;
  farm: FarmPlan;
  farm_steps: string[];
}

export interface Board {
  as_of: string;
  source: string;
  floor_usd: number;
  accounting: {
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
  model: {
    readiness: ReadinessMetrics;
    priced_peers: number;
    global_median_multiple: number;
    verdicts: { farm: number; watch: number; skip: number };
  };
  rows: BoardRow[];
}

export function buildBoard(snapshot: Snapshot): Board {
  const asOfMs = Date.parse(snapshot.as_of + "T00:00:00Z");
  const watchlist = new Set(snapshot.watchlist);
  const buckets = new Map<Bucket, Protocol[]>();
  for (const p of snapshot.protocols) {
    const b = classify(p);
    if (!buckets.has(b)) buckets.set(b, []);
    buckets.get(b)!.push(p);
  }
  const rankable = buckets.get("rankable") || [];
  const launched = snapshot.protocols.filter(hasToken);
  const preToken = snapshot.protocols.filter((p) => !hasToken(p));
  const shelved = (bucket: Bucket): number =>
    (buckets.get(bucket) || []).filter((p) => !hasToken(p)).length;

  // Readiness: train on every rankable protocol, report held-out
  // metrics, then fit on all rows to score the board.
  const trainRows: TrainRow[] = rankable.map((p) => ({
    p, raw: rawOf(p, asOfMs), y: hasToken(p) ? 1 : 0,
  }));
  const readiness = evaluateReadiness(trainRows);
  const ensemble = fitEnsemble(trainRows);
  const boardRows = trainRows.filter((r) => r.y === 0);
  const probabilities = predictEnsemble(ensemble, boardRows);
  const probabilityOf = new Map<string, number>();
  boardRows.forEach((r, i) =>
    probabilityOf.set(r.p.slug, round(probabilities[i], 4)));

  const peers = fitPeers(snapshot.protocols);

  const draft = boardRows.map((r) => {
    const quote = quotePeer(peers, r.p.category);
    const implied = Math.max(1,
      Math.round(r.p.tvl_usd * quote.peerMultiple));
    const probability = probabilityOf.get(r.p.slug) ?? 0;
    const expectedValue = Math.round(probability * implied);
    const { farm, verdict } = costFarm(r.p, probability, expectedValue);
    return { r, quote, implied, probability, expectedValue, farm, verdict };
  });
  // Rank by implied value; slug tie-break keeps the order total and
  // the implied column monotone non-increasing.
  draft.sort((a, b) => b.implied - a.implied
    || (a.r.p.slug < b.r.p.slug ? -1 : 1));
  const evOrder = [...draft].sort((a, b) =>
    b.expectedValue - a.expectedValue
    || (a.r.p.slug < b.r.p.slug ? -1 : 1));
  const evRankOf = new Map<string, number>();
  evOrder.forEach((d, i) => evRankOf.set(d.r.p.slug, i + 1));

  const verdicts = { farm: 0, watch: 0, skip: 0 };
  const rows: BoardRow[] = draft.map((d, i) => {
    verdicts[d.verdict]++;
    return {
      slug: d.r.p.slug,
      name: d.r.p.name,
      category: d.r.p.category,
      chains: d.r.p.chains,
      tvl_usd: d.r.p.tvl_usd,
      change_7d: d.r.p.change_7d,
      listed_at: d.r.p.listed_at,
      age_days: d.r.raw.ageDays,
      watchlist: watchlist.has(d.r.p.slug),
      rank: i + 1,
      implied_value_usd: d.implied,
      peer_multiple: d.quote.peerMultiple,
      peer_count: d.quote.peerCount,
      peer_median_multiple: d.quote.peerMedianMultiple,
      launch_probability: d.probability,
      expected_value_usd: d.expectedValue,
      ev_rank: evRankOf.get(d.r.p.slug) ?? 0,
      verdict: d.verdict,
      farm: d.farm,
      farm_steps: farmSteps(d.r.p, d.probability, d.implied,
        d.farm, d.verdict),
    };
  });

  return {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    accounting: {
      total: snapshot.protocols.length,
      ranked: rows.length,
      ranked_watchlist: rows.filter((r) => r.watchlist).length,
      ranked_early: rows.filter((r) => !r.watchlist).length,
      launched: launched.length,
      launched_cex: launched.filter((p) => p.category === "CEX").length,
      shelved_unlaunched: preToken.length - rows.length,
      shelved_excluded_category: shelved("excluded-category"),
      shelved_version_pool: shelved("version-pool"),
      shelved_wrapped_staked: shelved("wrapped-staked"),
      shelved_exchange_named: shelved("exchange-named"),
    },
    model: {
      readiness,
      priced_peers: peers.pricedPeers,
      global_median_multiple: round(peers.globalMedianMultiple, 6),
      verdicts,
    },
    rows,
  };
}
