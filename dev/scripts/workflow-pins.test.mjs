// Tests of workflow-pins.mjs (task workflows:check).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("workflow-pins.mjs", import.meta.url));
const commit = "fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09";
const pinned = `      - uses: actions/checkout@${commit} # v5.1.0`;

function check(files) {
  const folder = mkdtempSync(join(tmpdir(), "workflow-pins-"));
  try {
    for (const [name, lines] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, name)), { recursive: true });
      writeFileSync(join(folder, name), lines.join("\n"));
    }
    return spawnSync(process.execPath, [script, folder], { encoding: "utf8" });
  } finally {
    rmSync(folder, { recursive: true });
  }
}

const accepted = {
  "a commit with its version": pinned,
  "a step with a name": `        uses: actions/checkout@${commit} # v5.1.0`,
  "an action in a folder of its repository": `      - uses: owner/actions/setup.go@${commit} # v2`,
  "a workflow of this repository": "    uses: ./.github/workflows/desktop-build.yml",
  "an action of this repository": "      - uses: ./.github/actions/setup",
};
for (const [name, line] of Object.entries(accepted)) {
  test(`accepts ${name}`, () => {
    const result = check({ "workflows/ci.yml": ["jobs:", line] });
    assert.equal(result.status, 0, result.stderr);
  });
}

const refused = {
  "a tag": "      - uses: actions/checkout@v5",
  "a tag with a version as a comment": "      - uses: actions/checkout@v5 # v5.1.0",
  "a branch": "      - uses: actions/checkout@main",
  "no ref": "      - uses: actions/checkout",
  "a shortened commit": "      - uses: actions/checkout@fbc6f39 # v5.1.0",
  "a commit without its version": `      - uses: actions/checkout@${commit}`,
  "a commit with another comment": `      - uses: actions/checkout@${commit} # latest`,
  "an image": "      - uses: docker://alpine:3.23",
  "a path outside .github": "      - uses: ./dev/action",
  "a path that leaves .github": "      - uses: ./.github/../dev/action",
  "a quoted value": `      - uses: "actions/checkout@v5"`,
  "a quoted key": `      - "uses": actions/checkout@v5`,
  "a flow mapping": "      - { name: Checkout, uses: actions/checkout@v5 }",
  "a value on the next line": "      - uses:",
};
for (const [name, line] of Object.entries(refused)) {
  test(`refuses ${name}`, () => {
    // Next to one that is pinned, and named with its line.
    const result = check({ "workflows/ci.yml": ["jobs:", pinned, line] });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /workflows\/ci\.yml:3: /);
    assert.doesNotMatch(result.stderr, /ci\.yml:2: /);
  });
}

test("reads every workflow and the actions of the repository", () => {
  const result = check({
    "workflows/ci.yml": [pinned],
    "workflows/other.yaml": ["      - uses: actions/checkout@v5"],
    "actions/setup/action.yml": ["    - uses: actions/setup-go@v6"],
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /workflows\/other\.yaml:1: /);
  assert.match(result.stderr, /actions\/setup\/action\.yml:1: /);
});

test("passes over comments", () => {
  const result = check({ "workflows/ci.yml": ["# uses: actions/checkout@v5", pinned] });
  assert.equal(result.status, 0, result.stderr);
});

test("ends a comment at every line break the runner's YAML parser knows", () => {
  for (const end of ["\r", "\r\n", "\u0085", "\u2028", "\u2029"]) {
    const result = check({ "workflows/ci.yml": [pinned, `# a comment${end}      - uses: actions/checkout@v5`] });
    assert.equal(result.status, 1, JSON.stringify(end));
  }
});

test("fails where it finds no action", () => {
  const result = check({ "workflows/ci.yml": ["jobs:"], "release-please-config.json": ["{}"] });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No action found/);
});
