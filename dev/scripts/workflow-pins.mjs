// Refuses an action in the workflows that is not pinned to a commit with its version as a comment (task
// workflows:check, docs/specification.md 7.5): a tag or branch of an action can point elsewhere tomorrow. The argument
// is the folder .github: its workflows, and actions of the repository's own if there are any. An action named with a
// path outside it is refused as well, because nothing would check that one.
//
// It reads lines, not YAML, and accepts one spelling only. Every other line with a key `uses` is refused rather than
// passed over, a line of a script that looks like one included. A key spelled so that no line shows it (`? uses`, or
// with an escape) gets past it: that is no oversight but somebody hiding an action, which the review has to find.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const comment = /^\s*#/;
const key = /(?:^|[\s{,"'-])uses["']?\s*:/;
const pinned = /^\s*(?:- )?uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+(?:\.\d+)*$/;
// No dots but that of the file: `./.github/../dev/action` lies outside.
const local = /^\s*(?:- )?uses: \.\/\.github\/[\w/-]+(?:\.ya?ml)?$/;

const folder = process.argv[2];
if (!folder) {
  console.error("usage: node workflow-pins.mjs <folder .github>");
  process.exit(2);
}

let found = 0;
let refused = 0;
for (const name of readdirSync(folder, { recursive: true }).sort()) {
  if (!/\.ya?ml$/.test(name)) continue;
  const path = join(folder, name);
  for (const [index, line] of readFileSync(path, "utf8").split(/\r\n|[\r\n\u0085\u2028\u2029]/).entries()) {
    if (comment.test(line) || !key.test(line)) continue;
    found += 1;
    if (pinned.test(line) || local.test(line)) continue;
    refused += 1;
    console.error(`${path}:${index + 1}: ${line.trim()}`);
  }
}

if (refused > 0) {
  console.error("Not pinned: write every action as `uses: owner/action@<commit, 40 digits> # v1.2.3` (docs/repository.md)");
  process.exit(1);
}
// No action at all means a wrong folder, not workflows in order.
if (found === 0) {
  console.error(`No action found under ${folder}`);
  process.exit(1);
}
