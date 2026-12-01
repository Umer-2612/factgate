/**
 * Scores the gate against the labelled corpus.
 *
 *   npm run eval            in-memory facts (same as-of logic as the SQL)
 *   npm run eval -- --db    also runs every case through Postgres and checks the
 *                           reports are identical (needs DATABASE_URL)
 *
 * Writes results/eval.json and results/eval.md.
 */
import { execSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import pg from "pg";
import { DEMO_IE_TENANT_ID, seedToVersions, visibleTo } from "../src/facts/demo-facts.js";
import { PgFactSource } from "../src/facts/pg-facts.js";
import { InMemoryFactSource, type FactSource } from "../src/facts/types.js";
import { parseJourney } from "../src/journey/schema.js";
import { gateJourney } from "../src/rules/engine.js";
import type { Finding, RuleId } from "../src/rules/types.js";
import type { CorpusCase } from "./corpus.js";

const KNOWN_AT = new Date("2026-12-01T00:00:00Z");
const CLASSES: RuleId[] = ["FG001", "FG002", "FG003", "FG004", "FG005"];

interface CaseResult {
  caseId: string;
  difficulty: CorpusCase["difficulty"];
  defectClass: CorpusCase["defectClass"];
  note: string;
  expected: CorpusCase["expected"];
  predicted: { ruleId: RuleId; blockId: string | null }[];
  decision: "pass" | "block";
}

interface ClassScore {
  tp: number;
  fp: number;
  fn: number;
  located: number;
  locatable: number;
}

function errorFindings(findings: Finding[]) {
  return findings
    .filter((f) => f.severity === "error")
    .map((f) => ({ ruleId: f.ruleId, blockId: f.location?.blockId ?? null }));
}

function score(results: CaseResult[]): Record<RuleId | "ALL", ClassScore> {
  const table = Object.fromEntries(
    [...CLASSES, "ALL"].map((c) => [c, { tp: 0, fp: 0, fn: 0, located: 0, locatable: 0 }]),
  ) as Record<RuleId | "ALL", ClassScore>;
  for (const result of results) {
    const predicted = new Set(result.predicted.map((p) => p.ruleId));
    const expected = new Set(result.expected.map((e) => e.ruleId));
    for (const ruleId of CLASSES) {
      const row = table[ruleId];
      const all = table.ALL;
      if (expected.has(ruleId) && predicted.has(ruleId)) {
        row.tp += 1;
        all.tp += 1;
        const want = result.expected.find((e) => e.ruleId === ruleId)?.blockId ?? null;
        if (want !== null) {
          row.locatable += 1;
          all.locatable += 1;
          if (result.predicted.some((p) => p.ruleId === ruleId && p.blockId === want)) {
            row.located += 1;
            all.located += 1;
          }
        }
      } else if (expected.has(ruleId)) {
        row.fn += 1;
        all.fn += 1;
      } else if (predicted.has(ruleId)) {
        row.fp += 1;
        all.fp += 1;
      }
    }
  }
  return table;
}

const pct = (n: number, d: number) => (d === 0 ? "n/a" : `${((100 * n) / d).toFixed(1)}%`);

async function runAll(corpus: CorpusCase[], facts: FactSource): Promise<CaseResult[]> {
  const results: CaseResult[] = [];
  for (const entry of corpus) {
    const parsed = parseJourney(entry.journey);
    if (!parsed.ok)
      throw new Error(
        `${entry.caseId} does not match the schema: ${JSON.stringify(parsed.issues)}`,
      );
    const { report } = await gateJourney(parsed.journey, facts, KNOWN_AT);
    results.push({
      caseId: entry.caseId,
      difficulty: entry.difficulty,
      defectClass: entry.defectClass,
      note: entry.note,
      expected: entry.expected,
      predicted: errorFindings(report.findings),
      decision: report.decision,
    });
  }
  return results;
}

function table(results: CaseResult[]): string {
  const s = score(results);
  const lines = [
    "| Rule | Seeded | Caught (TP) | Missed (FN) | False positives | Recall | Precision | Pointed at the right block |",
    "|---|---|---|---|---|---|---|---|",
  ];
  for (const key of [...CLASSES, "ALL"] as const) {
    const r = s[key];
    lines.push(
      `| ${key} | ${r.tp + r.fn} | ${r.tp} | ${r.fn} | ${r.fp} | ${pct(r.tp, r.tp + r.fn)} | ${pct(r.tp, r.tp + r.fp)} | ${r.located}/${r.locatable} |`,
    );
  }
  return lines.join("\n");
}

function journeyLevel(results: CaseResult[]): string {
  const clean = results.filter((r) => r.defectClass === "clean");
  const defective = results.filter((r) => r.defectClass !== "clean");
  const cleanPassed = clean.filter((r) => r.decision === "pass").length;
  const blocked = defective.filter((r) => r.decision === "block").length;
  return [
    `- Clean journeys passed: ${cleanPassed}/${clean.length}`,
    `- Defective journeys blocked: ${blocked}/${defective.length}`,
  ].join("\n");
}

const corpus = JSON.parse(
  await readFile(new URL("./corpus.json", import.meta.url), "utf8"),
) as CorpusCase[];
const memory = new InMemoryFactSource(seedToVersions(visibleTo(DEMO_IE_TENANT_ID)));
const results = await runAll(corpus, memory);

let dbNote = "Not run (pass --db with DATABASE_URL set to compare against Postgres).";
if (process.argv.includes("--db")) {
  const url = process.env.DATABASE_URL;
  if (url === undefined) throw new Error("--db needs DATABASE_URL");
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  try {
    const viaDb = await runAll(corpus, new PgFactSource(pool, DEMO_IE_TENANT_ID));
    const differing = viaDb
      .filter((r, i) => JSON.stringify(r.predicted) !== JSON.stringify(results[i]?.predicted))
      .map((r) => r.caseId);
    dbNote =
      differing.length === 0
        ? `Ran all ${viaDb.length} cases through the Postgres as-of query as well; findings were identical to the in-memory run.`
        : `Postgres and in-memory findings differed for: ${differing.join(", ")}`;
  } finally {
    await pool.end();
  }
}

const sha = execSync("git rev-parse --short HEAD").toString().trim();
const problems = results.filter((r) => {
  const p = new Set(r.predicted.map((x) => x.ruleId));
  const e = new Set(r.expected.map((x) => x.ruleId));
  return [...p].some((x) => !e.has(x)) || [...e].some((x) => !p.has(x));
});

const markdown = `# Evaluation results

Command: \`npm run eval${process.argv.includes("--db") ? " -- --db" : ""}\`
Commit: \`${sha}\` (results are regenerated from \`eval/corpus.json\`; the corpus is built by \`npm run eval:corpus\`)
Facts known at: ${KNOWN_AT.toISOString()} (seed facts in \`src/facts/demo-facts.ts\`)
Cases: ${results.length} (${results.filter((r) => r.difficulty === "standard").length} standard, ${results.filter((r) => r.difficulty === "hard").length} hard)

A case counts as caught for a rule when the gate raises an error finding with that rule id. Warnings (FG006) are not counted. "Pointed at the right block" checks that the finding names the block the defect was planted in (journey-level findings such as a removed warning have no block and are left out of that column).

## All cases

${table(results)}

${journeyLevel(results)}

## Standard cases only

${table(results.filter((r) => r.difficulty === "standard"))}

## Hard cases only

Written by hand to probe known weak spots: numbers in words, euro amounts and years in free text, paraphrased warnings, deep branches, and harmless numbers that look like claims.

${table(results.filter((r) => r.difficulty === "hard"))}

## Every miss and false positive

| Case | Difficulty | Expected | Got | Note |
|---|---|---|---|---|
${problems.map((r) => `| ${r.caseId} | ${r.difficulty} | ${r.expected.map((e) => e.ruleId).join(", ") || "none"} | ${r.predicted.map((p) => p.ruleId).join(", ") || "none"} | ${r.note} |`).join("\n")}

## Postgres parity

${dbNote}
`;

await mkdir("results", { recursive: true });
await writeFile("results/eval.md", markdown);
await writeFile(
  "results/eval.json",
  `${JSON.stringify({ knownAt: KNOWN_AT, commit: sha, scores: score(results), results }, null, 1)}\n`,
);
console.log(markdown);
