// Token Radar entrypoint.
//
// Reads the sealed DefiLlama snapshot, builds the ranked pre-token board
// with lib/model.ts, and writes everything the gate and the dashboard
// need into the output directory:
//   board.json    the ranked board (rows, accounting, model metrics)
//   data.js       the same object as window.RADAR_DATA for the dashboard
//   dashboard/    copied page files
//   screenshots/  copied board/detail/filtered captures
//   dossier.json  buildDossier() over the output directory
//
// Local run:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out \
//     node main.ts --input ../token-radar-01-kit/input/snapshot.json
// Grading run: reads /input/snapshot.json, writes /output.

import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildBoard } from "./lib/model.ts";
import { buildDossier } from "./vendor/makefun-board.ts";

const here = dirname(fileURLToPath(import.meta.url));

function argValue(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const inputPath = argValue("--input") ?? "/input/snapshot.json";
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

const snapshot = JSON.parse(readFileSync(inputPath, "utf8"));
const board = buildBoard(snapshot);

mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, "board.json"),
  JSON.stringify(board, null, 1) + "\n");
writeFileSync(join(outputDir, "data.js"),
  "window.RADAR_DATA = " + JSON.stringify(board) + ";\n");

cpSync(join(here, "dashboard"), join(outputDir, "dashboard"),
  { recursive: true });
cpSync(join(here, "screenshots"), join(outputDir, "screenshots"),
  { recursive: true });

const dossier = buildDossier(outputDir, { text_max_bytes: 65536 });
writeFileSync(join(outputDir, "dossier.json"), dossier);

const a = board.accounting;
const v = board.model.verdicts;
console.log(
  `token-radar: ${a.ranked} rows (${a.ranked_watchlist} watchlist + ` +
  `${a.ranked_early} early), ${a.launched} launched, ` +
  `${a.shelved_unlaunched} shelved of ${a.total}; ` +
  `verdicts farm ${v.farm} / watch ${v.watch} / skip ${v.skip}; ` +
  `readiness AUC ${board.model.readiness.auc}; ` +
  `top ${board.rows[0].slug} at $${board.rows[0].implied_value_usd}`);
