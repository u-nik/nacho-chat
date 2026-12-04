// Erzeugt error-codes.ts aus den x-error-codes der API-Beschreibung; api:check übergibt einen anderen Zielpfad.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const SPEC = fileURLToPath(new URL("../../server/openapi/openapi.yaml", import.meta.url));
const TARGET = process.argv[2] ?? fileURLToPath(new URL("../src/lib/api/error-codes.ts", import.meta.url));
const METHODS = ["get", "put", "post", "delete", "patch", "head", "options"];

const spec = parse(readFileSync(SPEC, "utf8"));
const codes = new Set(spec["x-error-codes"] ?? []);
for (const [path, item] of Object.entries(spec.paths ?? {})) {
  for (const method of METHODS) {
    const operation = item[method];
    if (!operation) continue;
    if (!Array.isArray(operation["x-error-codes"])) {
      throw new Error(`${method.toUpperCase()} ${path}: x-error-codes fehlt`);
    }
    for (const code of operation["x-error-codes"]) codes.add(code);
  }
}

const sorted = [...codes].sort();
const lines = [
  "// Erzeugt von scripts/api-error-codes.mjs aus ../server/openapi/openapi.yaml. Nicht von Hand ändern.",
  "export const ERROR_CODES = [",
  ...sorted.map((code) => `  ${JSON.stringify(code)},`),
  "] as const;",
  "",
  "export type ErrorCode = (typeof ERROR_CODES)[number];",
  "",
];
writeFileSync(TARGET, lines.join("\n"));
