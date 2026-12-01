import type { FactUnit, FactVersion } from "../facts/types.js";

const DATE = new Intl.DateTimeFormat("en-IE", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

export function formatDate(date: Date): string {
  return DATE.format(date);
}

export function formatValue(value: number, unit: FactUnit): string {
  switch (unit) {
    case "percent":
      return `${value}%`;
    case "multiple":
      return `${value} times income`;
    case "eur":
      return `€${value.toLocaleString("en-IE")}`;
    case "years":
      return `${value} years`;
    case "text":
      return String(value);
  }
}

export function formatFact(fact: FactVersion): string {
  if (fact.valueNum !== null) return formatValue(fact.valueNum, fact.unit);
  return `"${fact.valueText ?? ""}"`;
}

/** "from 1 January 2023" / "from 1 January 2020 until 1 January 2023" */
export function formatValidity(fact: FactVersion): string {
  const from = `from ${formatDate(fact.validFrom)}`;
  return fact.validTo === null ? from : `${from} until ${formatDate(fact.validTo)}`;
}
