import assert from "node:assert/strict";
import test from "node:test";
import { MARKDOWN_READINGS_MAX, MARKDOWN_SYNC_LENGTH } from "../../src/constants/chat.ts";
import { markdownNow, requestReading } from "../../src/lib/markdown-reader.ts";
import { codeRanges } from "../../src/lib/markdown-syntax.ts";

test("das Urteil zu einem Text bleibt dasselbe, auch wenn mehr Texte zu sehen sind, als der Speicher hält", () => {
  // So fragt jede Nachricht der Reihe nach, wenn mehr Suchtreffer auf der Seite stehen, als der Speicher hält: Liefert die Frage jedes Mal einen neuen Wert, rendert React ohne Ende.
  const texts = Array.from({ length: MARKDOWN_READINGS_MAX + 50 }, (_, index) => `Treffer **${index}**`);
  const first = texts.map((text) => markdownNow(text));
  const second = texts.map((text) => markdownNow(text));
  for (const [index, verdict] of first.entries()) {
    assert.ok(Object.is(verdict, second[index]), `Text ${index}`);
    assert.equal(verdict, true);
  }
});

test("ein Urteil über einen langen Text ändert nicht, wo in ihm Code steht", () => {
  // Ohne Worker (wie hier) steht jeder lange Text als Text da, so wie nach einer überschrittenen Zeitgrenze.
  const text = `\`<@01a24c17-90a9-7cdb-be4e-5d75a5faca3f>\` ${"lang ".repeat(MARKDOWN_SYNC_LENGTH / 5)}`;
  requestReading(text);
  assert.equal(markdownNow(text), false);
  assert.deepEqual(codeRanges(text), [[0, 41]]);
});
