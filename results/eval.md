# Evaluation results

Command: `npm run eval -- --db`
Commit: `9eb65e8` (results are regenerated from `eval/corpus.json`; the corpus is built by `npm run eval:corpus`)
Facts known at: 2026-12-01T00:00:00.000Z (seed facts in `src/facts/demo-facts.ts`)
Cases: 148 (136 standard, 12 hard)

A case counts as caught for a rule when the gate raises an error finding with that rule id. Warnings (FG006) are not counted. "Pointed at the right block" checks that the finding names the block the defect was planted in (journey-level findings such as a removed warning have no block and are left out of that column).

## All cases

| Rule | Seeded | Caught (TP) | Missed (FN) | False positives | Recall | Precision | Pointed at the right block |
|---|---|---|---|---|---|---|---|
| FG001 | 20 | 20 | 0 | 0 | 100.0% | 100.0% | 20/20 |
| FG002 | 22 | 22 | 0 | 0 | 100.0% | 100.0% | 22/22 |
| FG003 | 22 | 22 | 0 | 0 | 100.0% | 100.0% | 5/5 |
| FG004 | 23 | 20 | 3 | 0 | 87.0% | 100.0% | 20/20 |
| FG005 | 22 | 20 | 2 | 1 | 90.9% | 95.2% | 20/20 |
| ALL | 109 | 104 | 5 | 1 | 95.4% | 99.0% | 87/87 |

- Clean journeys passed: 38/39
- Defective journeys blocked: 104/109

## Standard cases only

| Rule | Seeded | Caught (TP) | Missed (FN) | False positives | Recall | Precision | Pointed at the right block |
|---|---|---|---|---|---|---|---|
| FG001 | 20 | 20 | 0 | 0 | 100.0% | 100.0% | 20/20 |
| FG002 | 20 | 20 | 0 | 0 | 100.0% | 100.0% | 20/20 |
| FG003 | 20 | 20 | 0 | 0 | 100.0% | 100.0% | 5/5 |
| FG004 | 20 | 20 | 0 | 0 | 100.0% | 100.0% | 20/20 |
| FG005 | 20 | 20 | 0 | 0 | 100.0% | 100.0% | 20/20 |
| ALL | 100 | 100 | 0 | 0 | 100.0% | 100.0% | 85/85 |

## Hard cases only

Written by hand to probe known weak spots: numbers in words, euro amounts and years in free text, paraphrased warnings, deep branches, and harmless numbers that look like claims.

| Rule | Seeded | Caught (TP) | Missed (FN) | False positives | Recall | Precision | Pointed at the right block |
|---|---|---|---|---|---|---|---|
| FG001 | 0 | 0 | 0 | 0 | n/a | n/a | 0/0 |
| FG002 | 2 | 2 | 0 | 0 | 100.0% | 100.0% | 2/2 |
| FG003 | 2 | 2 | 0 | 0 | 100.0% | 100.0% | 0/0 |
| FG004 | 3 | 0 | 3 | 0 | 0.0% | n/a | 0/0 |
| FG005 | 2 | 0 | 2 | 1 | 0.0% | 0.0% | 0/0 |
| ALL | 9 | 4 | 5 | 1 | 44.4% | 80.0% | 2/2 |

## Every miss and false positive

| Case | Difficulty | Expected | Got | Note |
|---|---|---|---|---|
| ftb-fixed-137 | hard | FG004 | none | limit written in words (four and a half times) |
| ssb-fixed-2027-138 | hard | FG004 | none | limit written in words (four times) |
| savings-goal-139 | hard | FG005 | none | unbacked euro bonus in branch text |
| btl-fixed-140 | hard | FG005 | none | unbacked euro cashback in branch text |
| ftb-fixed-141 | hard | FG004 | none | term above the cap written in text (years are not extracted) |
| ftb-fixed-146 | hard | none | FG005 | clean, but says 'Apply 100% online' |

## Postgres parity

Ran all 148 cases through the Postgres as-of query as well; findings were identical to the in-memory run.
