import assert from "node:assert/strict";
import test from "node:test";
import { MARKDOWN_READINGS_MAX, MARKDOWN_SYNC_LENGTH } from "../../src/constants/chat.ts";
import { forgetText, markdownNow, requestReading } from "../../src/lib/markdown-reader.ts";
import { codeRanges, knownReading } from "../../src/lib/markdown-syntax.ts";

test("the verdict on a text stays the same, even when more texts are visible than the cache holds", () => {
  // This is how every message asks in turn when more search hits are on the page than the cache holds: if the
  // question returns a new value every time, React renders without end.
  const texts = Array.from({ length: MARKDOWN_READINGS_MAX + 50 }, (_, index) => `Treffer **${index}**`);
  const first = texts.map((text) => markdownNow(text));
  const second = texts.map((text) => markdownNow(text));
  for (const [index, verdict] of first.entries()) {
    assert.ok(Object.is(verdict, second[index]), `Text ${index}`);
    assert.equal(verdict, true);
  }
});

test("a verdict on a long text does not change where code is in it", () => {
  // Without a worker (as here) every long text is shown as plain text, as after an exceeded time limit.
  const text = `\`<@01a24c17-90a9-7cdb-be4e-5d75a5faca3f>\` ${"lang ".repeat(MARKDOWN_SYNC_LENGTH / 5)}`;
  requestReading(text);
  assert.equal(markdownNow(text), false);
  assert.deepEqual(codeRanges(text), [[0, 41]]);
});

test("a text that must not be kept is forgotten, a short one and a long one", () => {
  const short = "the **code** is 4711";
  const long = `the code is 4711 ${"lang ".repeat(MARKDOWN_SYNC_LENGTH / 5)}`;
  assert.equal(markdownNow(short), true);
  requestReading(long);
  assert.equal(markdownNow(long), false);
  assert.notEqual(knownReading(short), undefined);
  forgetText(short);
  forgetText(long);
  assert.equal(knownReading(short), undefined);
  assert.equal(markdownNow(long), undefined);
});
