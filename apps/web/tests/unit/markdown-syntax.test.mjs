import assert from "node:assert/strict";
import test from "node:test";
import { MARKDOWN_NESTING_MAX } from "../../src/constants/chat.ts";
import { codeRanges, flattenSyntax, nestsTooDeep, restrictSyntax } from "../../src/lib/markdown-syntax.ts";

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

  // Flach heißt: zusätzlich keine Zitate und Listen.
  flattenSyntax.call({ data: () => empty });
  assert.deepEqual(empty.micromarkExtensions[1].disable.null, ["blockQuote", "list"]);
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

test("mehr Zitate und Listenpunkte in einer Zeile als erlaubt: Der Text verschachtelt zu tief", () => {
  const max = MARKDOWN_NESTING_MAX;
  for (const marker of ["> ", ">", "- ", "* ", "+ ", "1. ", "12) ", "  - ", "\t>", "-\t"]) {
    assert.equal(nestsTooDeep(`${marker.repeat(max)}x`), false, JSON.stringify(marker));
    assert.equal(nestsTooDeep(`${marker.repeat(max + 1)}x`), true, JSON.stringify(marker));
  }
  // Gemischt, und in irgendeiner Zeile des Textes.
  assert.equal(nestsTooDeep(`> - ${"1. ".repeat(max - 1)}x`), true);
  assert.equal(nestsTooDeep(`Hallo\n\n${"> ".repeat(max + 1)}\nTschüss`), true);
  // Über Zeilen verteilt zählt nicht: So tief kommt ein Text in seiner Länge nicht.
  assert.equal(nestsTooDeep(`${"> ".repeat(max)}x\n`.repeat(3)), false);
  // Kein Listenzeichen: ohne Leerraum dahinter, mitten in der Zeile.
  assert.equal(nestsTooDeep("-".repeat(100)), false);
  assert.equal(nestsTooDeep("1.".repeat(100)), false);
  assert.equal(nestsTooDeep(`x ${"- ".repeat(100)}`), false);
  assert.equal(nestsTooDeep(""), false);
  // Ein leerer Listenpunkt am Ende der Zeile zählt.
  assert.equal(nestsTooDeep(`${"- ".repeat(max)}-`), true);
});

test("ein Text, der zu tief verschachtelt, wird ohne Zitate und Listen gelesen; Code darin bleibt Code", () => {
  const deep = "- ".repeat(MARKDOWN_NESTING_MAX + 1);
  assert.deepEqual(code(`${deep}\`a\` b\n\`\`\`\nc\n\`\`\``), ["`a`", "```\nc\n```"]);
  // Flach gibt es das Zitat nicht, das den offenen Zaun beendete: Er reicht bis zum Ende.
  assert.deepEqual(code(`${deep}x\n\n> \`\`\`\n> c\ndanach`), []);
  assert.deepEqual(code(`${deep}x\n\n\`\`\`\n> c\ndanach`), ["```\n> c\ndanach"]);
});

test("auch der längste und der am tiefsten verschachtelte Text kosten keine Sekunde und sprengen keinen Stapel", () => {
  // Die Nachricht eines anderen darf so aussehen, und jede Ansicht liest sie beim Zeichnen. Ohne die Grenze der Verschachtelung liefe der Parser bei den Listenzeichen in die Grenze des Aufrufstapels.
  const started = performance.now();
  assert.deepEqual(codeRanges(`${" ".repeat(200_000)}x`), [[0, 200_001]]);
  assert.deepEqual(codeRanges(`${"> ".repeat(100_000)}x`), []);
  assert.deepEqual(code(`${"- ".repeat(4_990)}\`x\``), ["`x`"]);
  assert.deepEqual(code(`${"> ".repeat(4_990)}\`x\``), ["`x`"]);
  assert.deepEqual(code(`${"> - ".repeat(2_495)}\`x\``), ["`x`"]);
  // So tief es unter der Grenze geht: jede Zeile voll, und jede so weit eingerückt, dass sie in der vorigen steckt.
  let nested = "";
  for (let indent = 0; nested.length < 9_000; indent += 2 * MARKDOWN_NESTING_MAX) {
    nested += `${" ".repeat(indent)}${"- ".repeat(MARKDOWN_NESTING_MAX)}\`x\`\n`;
  }
  assert.equal(nestsTooDeep(nested), false);
  assert.ok(codeRanges(nested).length > 10);
  assert.ok(performance.now() - started < 1_000);
});
