// Checks the rules from DESIGN.md that can be checked mechanically. Run through `npm run lint`.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

// Files in which a rule deliberately does not apply. Every line needs its reason.
const ALLOW = [
  // The theme defines the tokens and is the only place with raw color values.
  { file: "globals.css", rule: "raw-color" },
  // The presets are colors a person picks for their Space; deriveTheme turns them into tokens (DESIGN.md).
  { file: "constants/themes.ts", rule: "raw-color" },
];

const RULES = [
  {
    id: "raw-color",
    pattern: /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab)\(/,
    message: "Colors only through semantic tokens (DESIGN.md, Colors)",
  },
  {
    id: "text-size",
    pattern: /\btext-(?:xs|sm|base|lg|xl|[2-9]xl)\b/,
    message: "Typography only through the roles from DESIGN.md (text-title, text-body …)",
  },
  {
    id: "arbitrary-value",
    pattern: /\b(?:text|leading|tracking|font|rounded|shadow)-\[[^\]]+\]/,
    message: "No arbitrary values for typography, radius and shadow",
  },
  {
    id: "free-typography",
    pattern: /\b(?:leading|tracking)-[a-z0-9]+\b/,
    message: "Line height and letter spacing belong to the typography role",
  },
  {
    id: "palette-color",
    pattern:
      /\b(?:bg|text|border|ring|fill|stroke|outline|from|to|via)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|black|white)(?:-\d{2,3})?\b/,
    message: "No Tailwind palette colors, only semantic tokens",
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
