// Writes the names Slack gives emoji (apps/server/internal/slack/emoji.txt), which the import of a Slack workspace
// turns into the emoji (specification 3.34). Run it from apps/web after an update of emojibase-data:
//
//     node scripts/slack-emoji.mjs
//
// One name per line: the name, the emoji and, where a skin tone goes behind its first character, an asterisk.
import { writeFileSync } from "node:fs";
import data from "emojibase-data/en/data.json" with { type: "json" };
import names from "emojibase-data/en/shortcodes/iamcal.json" with { type: "json" };

const TONES = ["\u{1F3FB}", "\u{1F3FC}", "\u{1F3FD}", "\u{1F3FE}", "\u{1F3FF}"];
const target = new URL("../../server/internal/slack/emoji.txt", import.meta.url);

// Whether every skin tone of the emoji is the emoji with the tone behind its first character.
function takesTone({ emoji, skins }) {
  const [first, ...rest] = [...emoji];
  if (rest[0] === "\uFE0F") {
    rest.shift();
  }
  const own = new Set((skins ?? []).map((skin) => skin.emoji));
  return TONES.every((tone) => own.has([first, tone, ...rest].join("")));
}

const lines = [];
for (const entry of data) {
  for (const name of [names[entry.hexcode] ?? []].flat()) {
    lines.push(`${name} ${entry.emoji}${takesTone(entry) ? " *" : ""}`);
  }
}
writeFileSync(target, `${lines.sort().join("\n")}\n`);
process.stdout.write(`${lines.length} names\n`);
