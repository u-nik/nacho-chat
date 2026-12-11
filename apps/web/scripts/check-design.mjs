// Checks the rules from DESIGN.md that can be checked mechanically. Run through `npm run lint`.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// The client's sources; a test passes a folder of its own.
const SRC = process.argv[2] ?? fileURLToPath(new URL("../src", import.meta.url));

// Files in which a rule deliberately does not apply. Every line needs its reason.
const ALLOW = [
  // The theme defines the tokens and is the only place with raw color values, gradients and mixed colors.
  { file: "globals.css", rule: "raw-color" },
  { file: "globals.css", rule: "gradient" },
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
    id: "gradient",
    pattern: /\b(?:linear|radial|conic)-gradient\(|\bcolor-mix\(|\b(?:bg|mask)-(?:linear|radial|conic|gradient)\b/,
    message: "Gradients and mixed colors only through the tokens in globals.css (gradient-shell, gradient-primary …)",
  },
  {
    id: "color-opacity",
    pattern:
      /\b(?:bg|text|border|ring|outline|fill|stroke|shadow|decoration|divide|caret|placeholder|from|via|to)-[a-z][a-z0-9-]*\/(?!10(?![\w.]))[\d[(]/,
    message: "A color shows through another only at the levels of DESIGN.md: /10 for a status, the rest are tokens",
  },
  {
    id: "element-opacity",
    pattern: /\bopacity-(?!(?:0|50|100)(?![\w.]))[\d[(]/,
    message: "An element is hidden (0), dimmed (50) or shown (100); no other opacity (DESIGN.md, Colors)",
  },
  {
    id: "motion",
    // `duration-(--dur-1)` is a token too; any other value in parentheses is not. `ease-linear` is not a theme value:
    // resetting the curves in globals.css leaves it.
    pattern:
      /\b(?:duration|delay)-(?:\d|\[|\((?!--dur-[1-3]\)))|\bease-(?:\[|\((?!--ease-(?:out|spring)\))|linear\b)|\banimate-[[(]|\btransition-all\b/,
    message:
      "Motion only with the tokens (dur-1 … dur-3, ease-out, ease-spring, the animations of globals.css) and never on every property",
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
