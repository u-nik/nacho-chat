import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// scripts/check-design.mjs, run on a folder of sample sources: which lines it reports (DESIGN.md).
const SCRIPT = fileURLToPath(new URL("../../scripts/check-design.mjs", import.meta.url));

function findings(files) {
  const dir = mkdtempSync(join(tmpdir(), "nacho-design-"));
  try {
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), content);
    }
    const result = spawnSync(process.execPath, [SCRIPT, dir], { encoding: "utf8" });
    return result.stderr.split("\n").filter((line) => line !== "");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("the tokens and the named levels pass", () => {
  const ok = [
    'const a = "bg-surface-glass hover:bg-surface-glass text-foreground";',
    'const b = "bg-warning/10 border-warning bg-danger/10";',
    'const c = "opacity-0 opacity-50 opacity-100 group-hover:opacity-100";',
    'const d = "transition-colors -translate-y-1/2 w-1/2 avatar-tone";',
    'const e = "duration-(--dur-2) delay-(--dur-1) ease-(--ease-out) ease-spring";',
  ].join("\n");
  assert.deepEqual(findings({ "components/ok.tsx": ok }), []);
});

test("a gradient or a mixed color outside globals.css is reported, inside it is not", () => {
  const lines = findings({
    "components/a.tsx": [
      'const a = "bg-linear-to-r from-accent to-accent-hover";',
      'const b = { background: "radial-gradient(circle, red, blue)" };',
      'const c = { color: "color-mix(in oklch, var(--accent) 24%, var(--surface))" };',
      'const d = "bg-radial from-accent to-transparent";',
      'const e = "bg-conic from-accent";',
      'const f = "mask-linear-from-50%";',
      'const g = "mask-radial-at-center";',
    ].join("\n"),
    "globals.css": ":root { --x: linear-gradient(135deg, var(--accent), var(--accent-hover)); }\n",
  });
  assert.deepEqual(
    lines.map((line) => line.split(" ")[0]),
    [1, 2, 3, 4, 5, 6, 7].map((line) => `src/components/a.tsx:${line}`),
  );
});

test("a color at a level of its own, or an element at an opacity of its own, is reported", () => {
  const lines = findings({
    "components/a.tsx": [
      'const a = "bg-accent/24";',
      'const b = "text-muted/60";',
      'const c = "opacity-60";',
      'const d = "bg-warning/10.5";',
      'const e = "opacity-50.5";',
    ].join("\n"),
  });
  const at = (line) => lines.find((found) => found.startsWith(`src/components/a.tsx:${line} `)) ?? "";
  assert.equal(lines.length, 5);
  for (const line of [1, 2, 4]) {
    assert.match(at(line), /levels of DESIGN\.md/);
  }
  for (const line of [3, 5]) {
    assert.match(at(line), /hidden \(0\), dimmed \(50\) or shown \(100\)/);
  }
});

test("motion without the tokens, or on every property, is reported", () => {
  const lines = findings({
    "components/a.tsx": [
      'const a = "duration-200";',
      'const b = "delay-75";',
      'const c = "ease-[cubic-bezier(0,0,1,1)]";',
      'const d = "transition-all";',
      'const e = "animate-[spin_1s]";',
      'const f = "duration-(--custom)";',
      'const g = "delay-(--custom)";',
      'const h = "ease-(--custom)";',
      'const i = "animate-(--custom)";',
      'const j = "ease-linear";',
    ].join("\n"),
  });
  assert.equal(lines.length, 10);
});
