/**
 * Optional: have Claude draft journeys from eval/briefs.json, then gate them.
 * Skips, and writes no numbers, when ANTHROPIC_API_KEY is not set.
 *
 *   npm run eval:llm   ->  results/llm-drafts.md
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import Anthropic from "@anthropic-ai/sdk";
import { DEMO_IE_TENANT_ID, seedToVersions, visibleTo } from "../src/facts/demo-facts.js";
import { InMemoryFactSource, isValidAt, wasKnownAt } from "../src/facts/types.js";
import { DRAFT_MODEL, draftJourney, type Brief } from "../src/llm/draft.js";
import { appliesTo } from "../src/rules/disclosures.js";
import { gateJourney } from "../src/rules/engine.js";

const KNOWN_AT = new Date("2026-12-01T00:00:00Z");
const OUT = "results/llm-drafts.md";

await mkdir("results", { recursive: true });
if (process.env.ANTHROPIC_API_KEY === undefined || process.env.ANTHROPIC_API_KEY === "") {
  const message = `# LLM drafting results\n\nNot run: ANTHROPIC_API_KEY was not set when \`npm run eval:llm\` was last run (${new Date().toISOString().slice(0, 10)}). There are no LLM numbers in this repository.\n`;
  await writeFile(OUT, message);
  console.log(message);
  process.exit(0);
}

const briefs = JSON.parse(
  await readFile(new URL("./briefs.json", import.meta.url), "utf8"),
) as Brief[];
const versions = seedToVersions(visibleTo(DEMO_IE_TENANT_ID));
const facts = new InMemoryFactSource(versions);
const client = new Anthropic();

const rows: string[] = [];
const ruleCounts = new Map<string, number>();
let blocked = 0;
let passed = 0;
let notGated = 0;
let inputTokens = 0;
let outputTokens = 0;

for (const brief of briefs) {
  const publishAt = new Date(brief.publishAt);
  // Give the model the facts in force on the publish date, disclosures filtered to this journey.
  const catalogue = versions
    .filter((f) => isValidAt(f, publishAt) && wasKnownAt(f, KNOWN_AT))
    .filter(
      (f) =>
        f.kind !== "disclosure" ||
        appliesTo(f, {
          id: brief.id,
          version: 1,
          title: "x",
          product: brief.product,
          borrowerType: brief.borrowerType,
          rateType: brief.rateType,
          publishAt: brief.publishAt,
          screens: [],
        }),
    );
  try {
    const outcome = await draftJourney(client, brief, catalogue);
    inputTokens += outcome.inputTokens;
    outputTokens += outcome.outputTokens;
    if (outcome.kind !== "journey") {
      notGated += 1;
      const detail =
        outcome.kind === "invalid"
          ? outcome.issues.map((i) => `${i.path}: ${i.message}`).join("; ")
          : outcome.detail;
      rows.push(`| ${brief.id} | ${outcome.kind} | - | ${detail} |`);
      continue;
    }
    const { report } = await gateJourney(outcome.journey, facts, KNOWN_AT);
    const errors = report.findings.filter((f) => f.severity === "error");
    for (const f of errors) ruleCounts.set(f.ruleId, (ruleCounts.get(f.ruleId) ?? 0) + 1);
    if (report.decision === "block") blocked += 1;
    else passed += 1;
    rows.push(
      `| ${brief.id} | ${report.decision} | ${errors.map((f) => f.ruleId).join(", ") || "-"} | ${errors.map((f) => f.message.replace(/\|/g, "/")).join("<br>") || "-"} |`,
    );
  } catch (error) {
    notGated += 1;
    const detail =
      error instanceof Anthropic.APIError
        ? `API error ${String(error.status)}`
        : error instanceof Error
          ? error.message
          : "unknown error";
    rows.push(`| ${brief.id} | error | - | ${detail} |`);
  }
}

const markdown = `# LLM drafting results

Command: \`npm run eval:llm\`
Model: \`${DRAFT_MODEL}\`, run on ${new Date().toISOString()}
Briefs: ${briefs.length} (\`eval/briefs.json\`), facts known at ${KNOWN_AT.toISOString()}

- Drafts that reached the gate: ${passed + blocked}
- Passed: ${passed}
- Blocked: ${blocked}
- Not gated (refused, truncated, or failed schema validation): ${notGated}
- Error findings by rule: ${[...ruleCounts.entries()].map(([k, v]) => `${k} ${v}`).join(", ") || "none"}
- Tokens: ${inputTokens} in, ${outputTokens} out

| Brief | Outcome | Rules | Findings |
|---|---|---|---|
${rows.join("\n")}
`;
await writeFile(OUT, markdown);
console.log(markdown);
