import assert from "node:assert/strict";
import test from "node:test";
import {
  MARKDOWN_DEPTH_MAX,
  MARKDOWN_LENGTH_MAX,
  MARKDOWN_READINGS_MAX,
  MARKDOWN_SYNC_LENGTH,
} from "../../src/constants/chat.ts";
import {
  codeRanges,
  knownCodeRanges,
  knownReading,
  PLAIN,
  parseReading,
  readMarkdown,
  rememberReading,
  restrictSyntax,
  SYNTAX_PLUGINS,
} from "../../src/lib/markdown-syntax.ts";

// Der Code in einem Text, wie `codeRanges` ihn findet.
function code(text) {
  return codeRanges(text).map(([start, end]) => text.slice(start, end));
}

test("der Parser bekommt die abgeschaltete Syntax zu den Erweiterungen dazu", () => {
  const gfm = { gfm: true };
  const settings = { micromarkExtensions: [gfm] };
  restrictSyntax.call({ data: () => settings });
  assert.equal(settings.micromarkExtensions.length, 2);
  assert.equal(settings.micromarkExtensions[0], gfm);
  const disabled = settings.micromarkExtensions[1].disable.null;
  for (const construct of ["htmlFlow", "htmlText", "headingAtx", "setextUnderline", "labelStartImage", "table"]) {
    assert.equal(disabled.includes(construct), true, construct);
  }

  const empty = {};
  restrictSyntax.call({ data: () => empty });
  assert.equal(empty.micromarkExtensions.length, 1);

  // Wer eine Nachricht liest, liest sie mit dieser Syntax: die Darstellung und `readMarkdown`.
  assert.equal(SYNTAX_PLUGINS.includes(restrictSyntax), true);
});

test("Code steht zwischen Zäunen und zwischen Backticks, je mit seinen Zeichen", () => {
  assert.deepEqual(codeRanges("a `b` c\n```\nd\n```"), [
    [2, 5],
    [8, 17],
  ]);
  assert.deepEqual(code("``a ` b`` und `c`"), ["``a ` b``", "`c`"]);
  assert.deepEqual(code("~~~js\nx\n~~~\ndanach"), ["~~~js\nx\n~~~"]);
  // Ein Zaun, den niemand schließt, reicht bis zum Ende des Textes.
  assert.deepEqual(code("davor\n```\nx\ny"), ["```\nx\ny"]);
  // Kein Code: ein Backtick ohne Gegenstück, ein maskierter, drei mitten in der Zeile.
  assert.deepEqual(code("`offen"), []);
  assert.deepEqual(code("\\`a\\`"), []);
  assert.deepEqual(code("text ``` x"), []);
  assert.deepEqual(codeRanges(""), []);
  assert.deepEqual(codeRanges("Hallo @Ada, kein Code"), []);
});

test("in Zitaten und Listenpunkten gilt, was die Darstellung dort als Code zeigt", () => {
  // Der Zaun steht auf der Zeile des Zitats; die Zeichen des Zitats in den Zeilen darunter liegen im Bereich.
  assert.deepEqual(code("> ```\n> x\n> ```\ndanach"), ["```\n> x\n> ```"]);
  // Ein offener Zaun endet mit seinem Zitat oder Listenpunkt.
  assert.deepEqual(code("> ```\n> x\ndanach `y`"), ["```\n> x", "`y`"]);
  assert.deepEqual(code("- ```\n  x\n\n  y\ndanach"), ["```\n  x\n\n  y"]);
  // Auch wenn er auf einer eigenen Zeile unter dem Listenpunkt steht: Der nächste Punkt ist wieder Text.
  assert.deepEqual(code("- erstens\n  ```\n  x\n- zweitens"), ["```\n  x\n"]);
  // Im Listenpunkt ist ein vier Stellen eingerückter Zaun ein Zaun, wenn der Inhalt des Punkts so weit eingerückt ist.
  assert.deepEqual(code("1. Bauen:\n\n    ```sh\n    make @Ada\n\n    fertig\n    ```\ndanach"), [
    "```sh\n    make @Ada\n\n    fertig\n    ```",
  ]);
  // Ein Zitat im Listenpunkt: Die Leerzeile beendet das Zitat und mit ihm den Zaun.
  assert.deepEqual(code("- > ```\n  > x\n\n  > danach"), ["```\n  > x"]);
  // Mit einem Tab eingerückt.
  assert.deepEqual(code("-\t```\n\tx\n\t```\ndanach"), ["```\n\tx\n\t```"]);
});

test("was nur seine Einrückung zu Code macht, ist Code, und unter einem Listenpunkt erst weiter eingerückt", () => {
  assert.deepEqual(code("    x = 1\n\ndanach"), ["    x = 1"]);
  assert.deepEqual(code("\tx = 1\n\ndanach"), ["\tx = 1"]);
  // Hinter einem Absatz ist eine eingerückte Zeile dessen Fortsetzung.
  assert.deepEqual(code("Absatz\n    weiter"), []);
  // Unter einem Listenpunkt ist dieselbe Einrückung dessen Inhalt; Code beginnt vier Stellen weiter.
  assert.deepEqual(code("- a\n\n    b"), []);
  assert.deepEqual(code("- a\n\n      b"), ["    b"]);
});

// Betonung ineinander: je zwei Sterne eine Ebene.
function stars(count) {
  return `${"*".repeat(count)}x${"*".repeat(count)}`;
}

test("ein Text, dessen Baum tiefer reicht als erlaubt, lässt sich nicht als Markdown darstellen", () => {
  const max = MARKDOWN_DEPTH_MAX;
  // Was jemand tippt, liegt weit darunter.
  assert.equal(readMarkdown("- a\n  - b\n    - **c** _d_ `e`\n\n> zitat\n> > tiefer").markdown, true);
  assert.equal(readMarkdown(`${"- ".repeat(40)}eine Trennlinie aus Strichen`).markdown, true);
  // Zitate: je Zeichen eine Ebene, darunter Absatz und Text.
  assert.equal(readMarkdown(`${"> ".repeat(max - 2)}x`).markdown, true);
  assert.equal(readMarkdown(`${"> ".repeat(max - 1)}x`).markdown, false);
  // Listen: je Zeichen zwei Ebenen, die Liste und ihr Punkt.
  assert.equal(readMarkdown(`${"- ".repeat(max / 2 - 1)}x`).markdown, true);
  assert.equal(readMarkdown(`${"- ".repeat(max / 2)}x`).markdown, false);
  // Betonung zählt genauso: Sie steckt in der Zeile ineinander, ohne ein einziges Zitat.
  assert.equal(readMarkdown(stars(2 * (max - 2))).markdown, true);
  assert.equal(readMarkdown(stars(2 * (max - 1))).markdown, false);
  assert.equal(readMarkdown(`${"*a ".repeat(max)}x${" a*".repeat(max)}`).markdown, false);
  assert.equal(readMarkdown(`${"~~a ".repeat(max)}x${" a~~".repeat(max)}`).markdown, false);
});

test("in einem Text, der sich nicht darstellen lässt, ist nichts Code", () => {
  const deep = "- ".repeat(MARKDOWN_DEPTH_MAX);
  assert.deepEqual(readMarkdown(`${deep}\`a\``), { markdown: false, code: [] });
  assert.deepEqual(codeRanges(`${deep}\`a\`\n\n\`\`\`\nb\n\`\`\``), []);
});

test("woran die Darstellung scheiterte, das lässt sich lesen, ohne zu scheitern", () => {
  // Jeder dieser Texte ist so lang, wie eine Nachricht sein darf, und nähme ohne die Grenze jedem den Verlauf, der die Konversation öffnet: Der Parser oder die Darstellung dahinter läuft in die Grenze des Aufrufstapels.
  let stairs = "";
  for (let step = 0; stairs.length < 9_500; step += 1) {
    stairs += `${"\t".repeat(8 * step)}${"- ".repeat(16)}x\n`;
  }
  for (const text of [
    `${"- ".repeat(4_990)}x`,
    `${"> ".repeat(4_990)}x`,
    `${"> - ".repeat(2_495)}x`,
    stars(4_999),
    `${"*a ".repeat(1_600)}x${" a*".repeat(1_600)}`,
    stairs,
  ]) {
    assert.equal(readMarkdown(text).markdown, false, text.slice(0, 12));
  }
});

test("ein Text, der weit länger ist, als eine Nachricht sein darf, wird nicht gelesen", () => {
  const code = "`a` ";
  const fits = code + "x".repeat(MARKDOWN_LENGTH_MAX - code.length);
  assert.deepEqual(readMarkdown(fits), { markdown: true, code: [[0, 3]] });
  assert.deepEqual(readMarkdown(`${fits}x`), { markdown: false, code: [] });
  assert.deepEqual(codeRanges(`${fits}x`), []);
});

test("ein Zeichen am Anfang, das der Parser überspringt, verschiebt die Bereiche nicht", () => {
  const text = "﻿`a` b";
  assert.deepEqual(code(text), ["`a`"]);
  assert.deepEqual(codeRanges(text), [[1, 4]]);
});

test("was gelesen wurde, bleibt gemerkt, aber nicht mehr als eine feste Zahl von Texten", () => {
  const first = readMarkdown("`gemerkt`");
  assert.equal(readMarkdown("`gemerkt`"), first);
  for (let index = 0; index < MARKDOWN_READINGS_MAX; index += 1) {
    readMarkdown(`\`anderes ${index}\``);
  }
  const again = readMarkdown("`gemerkt`");
  assert.notEqual(again, first);
  assert.deepEqual(again, first);
});

test("parseReading liest ohne Gedächtnis, wie der Worker; was er liest, merkt sich die Seite erst mit rememberReading", () => {
  const text = "`nur im Worker` gelesen";
  const reading = parseReading(text);
  assert.deepEqual(reading, { markdown: true, code: [[0, 15]] });
  assert.equal(knownReading(text), undefined);
  rememberReading(text, reading);
  assert.equal(knownReading(text), reading);
  assert.equal(readMarkdown(text), reading);
  // Was zu lang ist, steht ohne Lesen fest.
  assert.equal(knownReading("a".repeat(MARKDOWN_LENGTH_MAX + 1)), PLAIN);
});

test("ohne Warten bekannt: Code in kurzen Texten und in langen, die schon gelesen sind; ein ungelesener langer gilt als ohne Code", () => {
  assert.deepEqual(knownCodeRanges("kurz `code`"), [[5, 11]]);
  const long = `${"x".repeat(MARKDOWN_SYNC_LENGTH)} \`code\` <@id>`;
  assert.deepEqual(knownCodeRanges(long), []);
  rememberReading(long, parseReading(long));
  assert.equal(knownCodeRanges(long).length, 1);
  assert.deepEqual(knownCodeRanges(`${"x".repeat(MARKDOWN_SYNC_LENGTH)} ohne`), []);
});
