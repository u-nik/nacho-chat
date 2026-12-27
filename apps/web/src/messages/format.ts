// What the generated texts call (scripts/messages.ts).

interface Cases {
  other: string;
  [name: string]: string;
}

// The numbers and plural forms of a language. A case for an exact number (`=0`) goes before the form.
export function formatOf(language: string) {
  const numbers = new Intl.NumberFormat(language);
  const by = (rules: Intl.PluralRules) => (value: number, cases: Cases) =>
    cases[`=${value}`] ?? cases[rules.select(value)] ?? cases.other;
  return {
    number: (value: number) => numbers.format(value),
    plural: by(new Intl.PluralRules(language)),
    ordinal: by(new Intl.PluralRules(language, { type: "ordinal" })),
  };
}

export function choose(value: string, cases: Cases): string {
  return (Object.hasOwn(cases, value) ? cases[value] : undefined) ?? cases.other;
}
