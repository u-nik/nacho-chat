// Schlägt fehl, wenn src/lib/api/schema.ts oder error-codes.ts nicht mehr zur API-Beschreibung passen.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const spec = join(root, "../server/openapi/openapi.yaml");
const temp = mkdtempSync(join(tmpdir(), "nacho-api-check-"));

try {
  execFileSync(join(root, "node_modules/.bin/openapi-typescript"), [spec, "-o", join(temp, "schema.ts")], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  });
  execFileSync(process.execPath, [join(root, "scripts/api-error-codes.mjs"), join(temp, "error-codes.ts")], {
    cwd: root,
    stdio: "inherit",
  });

  const stale = ["schema.ts", "error-codes.ts"].filter(
    (name) => readFileSync(join(temp, name), "utf8") !== readFileSync(join(root, "src/lib/api", name), "utf8"),
  );
  if (stale.length > 0) {
    process.stderr.write(
      `Nicht aktuell: ${stale.map((name) => `src/lib/api/${name}`).join(", ")}. Bitte \`npm run api:generate\` ausführen.\n`,
    );
    process.exitCode = 1;
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
