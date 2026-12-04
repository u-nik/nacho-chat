// Prüft die Regeln aus DESIGN.md, die sich mechanisch prüfen lassen. Aufruf über `npm run lint`.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

// Dateien, in denen eine Regel bewusst nicht gilt. Jede Zeile braucht ihren Grund.
const ALLOW = [
  // Das Theme definiert die Tokens und ist die einzige Stelle mit rohen Farbwerten.
  { file: "globals.css", rule: "raw-color" },
];

const RULES = [
  {
    id: "raw-color",
    pattern: /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab)\(/,
    message: "Farben nur über semantische Tokens (DESIGN.md, Farben)",
  },
  {
    id: "text-size",
    pattern: /\btext-(?:xs|sm|base|lg|xl|[2-9]xl)\b/,
    message: "Schrift nur über die Rollen aus DESIGN.md (text-title, text-body …)",
  },
  {
    id: "arbitrary-value",
    pattern: /\b(?:text|leading|tracking|font|rounded|shadow)-\[[^\]]+\]/,
    message: "Keine freien Werte für Schrift, Radius und Schatten",
  },
  {
    id: "free-typography",
    pattern: /\b(?:leading|tracking)-[a-z0-9]+\b/,
    message: "Zeilenhöhe und Laufweite gehören zur Schriftrolle",
  },
  {
    id: "palette-color",
    pattern:
      /\b(?:bg|text|border|ring|fill|stroke|outline|from|to|via)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white)(?:-\d{2,3})?\b/,
    message: "Keine Palettenfarben von Tailwind, nur semantische Tokens",
  },
];

function* sourceFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* sourceFiles(path);
    } else if (/\.(?:tsx?|css)$/.test(entry.name) && !entry.name.endsWith(".gen.ts")) {
      yield path;
    }
  }
}

const findings = [];
for (const path of sourceFiles(SRC)) {
  const file = relative(SRC, path);
  if (file.startsWith("lib/api/schema.ts") || file.startsWith("lib/api/error-codes.ts")) continue;
  const lines = readFileSync(path, "utf8").split("\n");
  for (const rule of RULES) {
    if (ALLOW.some((entry) => entry.file === file && entry.rule === rule.id)) continue;
    lines.forEach((line, index) => {
      if (rule.pattern.test(line)) {
        findings.push(`src/${file}:${index + 1} ${rule.message}`);
      }
    });
  }
}

if (findings.length > 0) {
  process.stderr.write(`${findings.join("\n")}\n`);
  process.exitCode = 1;
}
