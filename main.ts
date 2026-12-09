// Token Radar entrypoint. Reads the frozen snapshot, builds the ranked
// board with lib/model.ts, and writes everything the grader and the
// dashboard need into the output directory: board.json for the gate,
// data.js for the page, copies of dashboard/ and screenshots/, and the
// dossier the judge reads, built by the vendored library byte for byte.

import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  accounting,
  buildBoard,
  peerMultiples,
  readinessCrossValidation,
  type Snapshot,
} from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const repoRoot = dirname(fileURLToPath(import.meta.url));

function argumentValue(flag: string): string | null {
  const index = process.argv.indexOf(flag);
  return index >= 0 && index + 1 < process.argv.length
    ? process.argv[index + 1]
    : null;
}

function loadSnapshot(): Snapshot {
  const inputPath = argumentValue('--input') ?? '/input/snapshot.json';
  return JSON.parse(readFileSync(inputPath, 'utf8')) as Snapshot;
}

function outputDirectory(): string {
  return process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
}

function main(): void {
  const snapshot = loadSnapshot();
  const outDir = outputDirectory();
  mkdirSync(outDir, { recursive: true });

  const rows = buildBoard(snapshot);
  const ledger = accounting(snapshot);
  if (
    ledger.ranked + ledger.launched + ledger.shelved_unlaunched !== ledger.total ||
    rows.length !== ledger.ranked
  ) {
    throw new Error('accounting does not reconcile to the snapshot size');
  }
  const readiness = readinessCrossValidation(snapshot);
  const peers = peerMultiples(snapshot.protocols);
  const verdicts = { farm: 0, watch: 0, skip: 0 };
  for (const row of rows) verdicts[row.verdict] += 1;

  // One payload serves both readers: the gate reads rows out of board.json,
  // the dashboard renders the same object from data.js, so the page and the
  // board can never disagree about a number.
  const payload = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    accounting: ledger,
    model: {
      readiness,
      priced_peers: peers.priced_peers,
      global_median_multiple: Math.round(peers.global_median * 1e6) / 1e6,
      verdicts,
    },
    rows,
  };
  writeFileSync(join(outDir, 'board.json'), `${JSON.stringify(payload, null, 2)}\n`);
  writeFileSync(
    join(outDir, 'data.js'),
    `window.RADAR_DATA = ${JSON.stringify(payload)};\n`,
  );

  cpSync(join(repoRoot, 'dashboard'), join(outDir, 'dashboard'), {
    recursive: true,
  });
  cpSync(join(repoRoot, 'screenshots'), join(outDir, 'screenshots'), {
    recursive: true,
  });
  writeFileSync(
    join(outDir, 'dossier.json'),
    buildDossier(outDir, { text_max_bytes: 65536 }),
  );

  const top = rows[0];
  console.log(
    `token-radar: ${rows.length} rows (${ledger.ranked_watchlist} watchlist + ` +
      `${ledger.ranked_early} early), ${ledger.launched} launched, ` +
      `${ledger.shelved_unlaunched} shelved of ${ledger.total}; ` +
      `verdicts farm ${verdicts.farm} / watch ${verdicts.watch} / skip ${verdicts.skip}; ` +
      `readiness AUC ${readiness.auc}; top ${top.slug} at $${top.implied_value_usd}`,
  );
}

main();
