import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const FILES = {
  "web client": "../../src/messages/fr.json",
  server: "../../../server/internal/locale/messages/fr.json",
  "desktop client": "../../../desktop/src/messages/fr.json",
};

function* textsOf(tree, path = "") {
  for (const [key, value] of Object.entries(tree)) {
    if (typeof value === "string") {
      yield [path + key, value];
    } else {
      yield* textsOf(value, `${path}${key}.`);
    }
  }
}

// What French sets apart from the word in front of it with a space that does not break: a line would otherwise begin
// with the sign. The colons of the name of an emoji (`:party:`) and of code (`mailto:`, `Authorization:`, `v1:`) are none
// of a sentence.
const MISTAKES = {
  "a space that breaks before a sign": / (?:[?!;%»]|:(?!\w|\{))/u,
  "a space that breaks after an opening quotation mark": /« /u,
  "no space at a quotation mark": /«[^\u00a0\u202f]|[^\u00a0\u202f]»/u,
  "no space before a sign": /[\p{L}\p{N})}»][?!;](?!\w)/u,
  "no space before a colon": /(?<!Authorization|mailto|v1|:[\w-]+|:\{\w+\})(?<=[\p{L}\p{N})}»]):(?=\s|$)/u,
  "a straight apostrophe": /\p{L}'\p{L}/u,
  "quotation marks of another language": /["“”„]/u,
  "a space before an ellipsis": / …(?!\u00a0»)/u,
};

for (const [name, path] of Object.entries(FILES)) {
  test(`the French texts of the ${name} have the spaces and the apostrophe of French`, () => {
    const texts = [...textsOf(JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")))];
    assert.ok(texts.length > 0);
    const found = texts.flatMap(([key, text]) =>
      Object.entries(MISTAKES)
        .filter(([, mistake]) => mistake.test(text))
        .map(([mistake]) => `${key}: ${mistake}`),
    );
    assert.deepEqual(found, []);
  });
}
