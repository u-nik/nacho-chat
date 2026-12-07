import assert from "node:assert/strict";
import test from "node:test";
import { MARKDOWN_DEPTH_MAX, MARKDOWN_LENGTH_MAX } from "../../src/constants/chat.ts";
import {
  commandName,
  commandText,
  decodeMentions,
  encodeMentions,
  insertAt,
  mentionToken,
  pickText,
  splitMentions,
  submissionOf,
  triggerAt,
  usedPicks,
  withPick,
} from "../../src/lib/mentions.ts";

const ADA_ID = "11111111-1111-4111-8111-111111111111";
const ANNA_ID = "22222222-2222-4222-8222-222222222222";
const DEV_ID = "33333333-3333-4333-8333-333333333333";
const ADA = { kind: "member", id: ADA_ID, name: "Ada Lovelace" };
const ANNA = { kind: "member", id: ANNA_ID, name: "Ada" };
const DEV = { kind: "channel", id: DEV_ID, name: "entwicklung" };

test("ein Text zerfällt in Text und die Kennungen darin", () => {
  assert.deepEqual(splitMentions(`Hallo <@${ADA_ID}>, siehe <#${DEV_ID}> <@channel><@here>!`), [
    { kind: "text", text: "Hallo " },
    { kind: "member", id: ADA_ID },
    { kind: "text", text: ", siehe " },
    { kind: "conversation", id: DEV_ID },
    { kind: "text", text: " " },
    { kind: "all", scope: "channel" },
    { kind: "all", scope: "here" },
    { kind: "text", text: "!" },
  ]);
  assert.deepEqual(splitMentions("ohne alles"), [{ kind: "text", text: "ohne alles" }]);
  assert.deepEqual(splitMentions(""), []);
});

test("was keine Kennung ist, bleibt Text", () => {
  for (const text of [
    "<@alle>",
    "<@123>",
    "<#channel>",
    `<@ ${ADA_ID}>`,
    "<@AAAAAAAA-1111-4111-8111-111111111111>",
    "<@channel",
  ]) {
    assert.deepEqual(splitMentions(text), [{ kind: "text", text }], text);
  }
});

test("aus Namen der Auswahl werden beim Senden Kennungen", () => {
  assert.equal(
    encodeMentions("Hallo @Ada Lovelace, siehe #entwicklung.", [ADA, DEV], false),
    `Hallo <@${ADA_ID}>, siehe <#${DEV_ID}>.`,
  );
  assert.equal(encodeMentions("@Ada Lovelace @Ada Lovelace", [ADA], false), `<@${ADA_ID}> <@${ADA_ID}>`);
});

test("der längere Name gilt vor dem kürzeren, der in ihm steckt", () => {
  assert.equal(encodeMentions("@Ada Lovelace und @Ada", [ANNA, ADA], false), `<@${ADA_ID}> und <@${ANNA_ID}>`);
});

test("ein Name gilt nur als ganzes Wort und nicht in einer Adresse", () => {
  assert.equal(encodeMentions("@Adam", [ANNA], false), "@Adam");
  assert.equal(encodeMentions("post@Ada", [ANNA], false), "post@Ada");
  assert.equal(encodeMentions("(@Ada)", [ANNA], false), `(<@${ANNA_ID}>)`);
  assert.equal(encodeMentions("@Ada's", [ANNA], false), `<@${ANNA_ID}>'s`);
  assert.equal(encodeMentions("c#entwicklung", [DEV], false), "c#entwicklung");
});

test("wen niemand ausgewählt hat, der bleibt Text: Namen sind nicht eindeutig", () => {
  assert.equal(encodeMentions("Hallo @Ada", [], false), "Hallo @Ada");
  assert.equal(encodeMentions("#entwicklung", [], false), "#entwicklung");
});

test("@channel und @here werden nur zur Kennung, wo die Person sie verwenden darf", () => {
  assert.equal(encodeMentions("@channel und @here!", [], true), "<@channel> und <@here>!");
  assert.equal(encodeMentions("@channel und @here!", [], false), "@channel und @here!");
  assert.equal(encodeMentions("@channels @hereby x@here", [], true), "@channels @hereby x@here");
});

test("zum Bearbeiten werden aus Kennungen wieder Namen, und die Auswahl kommt mit", () => {
  const body = `Hallo <@${ADA_ID}>, siehe <#${DEV_ID}> <@channel> <@${ADA_ID}>`;
  const decoded = decodeMentions(body, [{ id: ADA_ID, name: "Ada Lovelace" }], (id) =>
    id === DEV_ID ? "entwicklung" : null,
  );
  assert.equal(decoded.text, "Hallo @Ada Lovelace, siehe #entwicklung @channel @Ada Lovelace");
  assert.deepEqual(decoded.picks, [ADA, DEV]);
  assert.equal(encodeMentions(decoded.text, decoded.picks, true), body);
});

test("eine Kennung ohne bekannten Namen bleibt stehen und geht unverändert wieder hinaus", () => {
  const body = `<@${ADA_ID}> <#${DEV_ID}>`;
  const decoded = decodeMentions(body, [{ id: ADA_ID, name: "" }], () => null);
  assert.deepEqual(decoded, { text: body, picks: [] });
  assert.equal(encodeMentions(decoded.text, decoded.picks, false), body);
});

test("in Code bleibt, was getippt wurde: Der Verlauf zeigt dort keine Namen für Kennungen", () => {
  const anna = `<@${ANNA_ID}>`;
  assert.equal(
    encodeMentions("Im Skript steht `notify('@here')`, also @here", [], true),
    "Im Skript steht `notify('@here')`, also <@here>",
  );
  assert.equal(encodeMentions("`@Ada` und @Ada", [ANNA], false), `\`@Ada\` und ${anna}`);
  assert.equal(
    encodeMentions("```\n@Ada in #entwicklung\n```\n@Ada", [ANNA, DEV], false),
    `\`\`\`\n@Ada in #entwicklung\n\`\`\`\n${anna}`,
  );
  // Zwei Backticks schließen nur zwei; ein einzelner dazwischen gehört zum Code.
  assert.equal(encodeMentions("``a ` @Ada`` @Ada", [ANNA], false), `\`\`a \` @Ada\`\` ${anna}`);
  // Ein Backtick ohne Gegenstück ist Text, und über eine Leerzeile reicht Code in der Zeile nicht.
  assert.equal(encodeMentions("`offen @Ada", [ANNA], false), `\`offen ${anna}`);
  assert.equal(encodeMentions("`a\n\n@Ada `b", [ANNA], false), `\`a\n\n${anna} \`b`);
  // Ein Zaun, den niemand schließt, reicht bis zum Ende; Tilden schließen nur Tilden.
  assert.equal(encodeMentions("```js\n@here", [], true), "```js\n@here");
  assert.equal(
    encodeMentions("~~~\n@here\n```\n@here\n~~~~\n@here", [], true),
    "~~~\n@here\n```\n@here\n~~~~\n<@here>",
  );
  // Drei Backticks mitten in der Zeile sind kein Zaun.
  assert.equal(encodeMentions("text ``` @Ada", [ANNA], false), `text \`\`\` ${anna}`);
  // Ein Zaun steht auch auf der Zeile eines Listenpunkts oder Zitats; sein Inhalt steht dann so eingerückt wie der des Behälters.
  for (const [open, inside, close] of [
    ["- ```", "  ", "  ```"],
    ["* ```", "  ", "  ```"],
    ["1. ```js", "   ", "   ```"],
    ["2) ~~~", "   ", "   ~~~"],
    ["> ```", "> ", "> ```"],
    [">```", ">", ">```"],
    ["- > ```", "  > ", "  > ```"],
    ["-     ```", "      ", "      ```"],
    ["   ```", "", "   ```"],
  ]) {
    assert.equal(
      encodeMentions(`${open}\n${inside}@Ada\n${close}\n@Ada`, [ANNA], false),
      `${open}\n${inside}@Ada\n${close}\n${anna}`,
      open,
    );
  }
  // Ein offener Zaun endet mit seinem Behälter: Was hinter dem Zitat oder dem Listenpunkt steht, ist wieder Text. Eine Leerzeile beendet ein Zitat, einen Listenpunkt nicht.
  assert.equal(encodeMentions("> ```\n> code\n@Ada", [ANNA], false), `> \`\`\`\n> code\n${anna}`);
  assert.equal(encodeMentions("> ```\n> code\n\n@Ada", [ANNA], false), `> \`\`\`\n> code\n\n${anna}`);
  assert.equal(encodeMentions("- ```\n@Ada", [ANNA], false), `- \`\`\`\n${anna}`);
  assert.equal(encodeMentions("- ```\n  code\n\n  @Ada\n@Ada", [ANNA], false), `- \`\`\`\n  code\n\n  @Ada\n${anna}`);
  assert.equal(encodeMentions("> > ```\n> > @Ada\n> @Ada", [ANNA], false), `> > \`\`\`\n> > @Ada\n> ${anna}`);
  // Ein Zaun auf einer eigenen Zeile unter dem Listenpunkt gehört zu ihm: Vier Stellen eingerückt ist er dort ein Zaun, und offen endet er mit dem Punkt.
  assert.equal(
    encodeMentions("1. Bauen:\n\n    ```sh\n    git log --author=@here\n\n    make\n    ```\n@here", [], true),
    "1. Bauen:\n\n    ```sh\n    git log --author=@here\n\n    make\n    ```\n<@here>",
  );
  assert.equal(
    encodeMentions("- erstens\n  ```\n  @Ada\n- zweitens @Ada", [ANNA], false),
    `- erstens\n  \`\`\`\n  @Ada\n- zweitens ${anna}`,
  );
  // Was nur seine Einrückung zu Code macht, ist auch Code.
  assert.equal(encodeMentions("    @Ada\n\n@Ada", [ANNA], false), `    @Ada\n\n${anna}`);
  // Ein Text, der sich nicht als Markdown darstellen lässt, steht als Text da: Dann ist auch nichts darin Code.
  const deep = "- ".repeat(MARKDOWN_DEPTH_MAX);
  assert.equal(encodeMentions(`${deep}\`@Ada\``, [ANNA], false), `${deep}\`${anna}\``);
  const long = "x".repeat(MARKDOWN_LENGTH_MAX);
  assert.equal(encodeMentions(`\`@Ada\` ${long}`, [ANNA], false), `\`${anna}\` ${long}`);
  // In einem Zaun ist die Zeile eines Listenpunkts Code und schließt nichts; eine weiter eingerückte Zeile auch nicht.
  assert.equal(encodeMentions("```\n- ```\n@Ada\n```\n@Ada", [ANNA], false), `\`\`\`\n- \`\`\`\n@Ada\n\`\`\`\n${anna}`);
  assert.equal(
    encodeMentions("```\ntext\n    ```\n@Ada\n```\n@Ada", [ANNA], false),
    `\`\`\`\ntext\n    \`\`\`\n@Ada\n\`\`\`\n${anna}`,
  );
  // Vier Leerzeichen eingerückt ist es kein Zaun, der bis zum Ende des Textes reichte.
  assert.equal(encodeMentions("      ```\n@Ada", [ANNA], false), `      \`\`\`\n${anna}`);
  assert.equal(encodeMentions("Hallo\n    ``` @Ada bitte", [ANNA], false), `Hallo\n    \`\`\` ${anna} bitte`);
  // Ein Strich oder eine Zahl ohne Leerzeichen dahinter beginnt keine Liste.
  assert.equal(encodeMentions("-``` @Ada", [ANNA], false), `-\`\`\` ${anna}`);
  // Ein maskierter Backtick ist ein Zeichen und beginnt keinen Code; ein maskierter Rückstrich maskiert nichts.
  assert.equal(encodeMentions("\\`@Ada\\`", [ANNA], false), `\\\`${anna}\\\``);
  assert.equal(encodeMentions("\\\\`@Ada`", [ANNA], false), "\\\\`@Ada`");
  // Drei Rückstriche: ein maskierter Rückstrich und ein maskierter Backtick. Der zweite Backtick bleibt ohne Gegenstück.
  assert.equal(encodeMentions("\\\\\\`@Ada` @Ada", [ANNA], false), `\\\\\\\`${anna}\` ${anna}`);
  // In Code gilt kein Rückstrich: Der Backtick dahinter schließt.
  assert.equal(encodeMentions("`a\\` @Ada", [ANNA], false), `\`a\\\` ${anna}`);
});

test("ein Zeichen im Namen, der eben zur Kennung wurde, beginnt keine zweite", () => {
  const odd = { kind: "member", id: ADA_ID, name: "Ada @here" };
  assert.equal(encodeMentions("@Ada @here und @here", [odd], true), `<@${ADA_ID}> und <@here>`);
  const channel = { kind: "channel", id: DEV_ID, name: "a#b" };
  assert.equal(encodeMentions("#a#b", [channel, { kind: "channel", id: ANNA_ID, name: "b" }], false), `<#${DEV_ID}>`);
});

test("eine Kennung steht im Text, wie sie gelesen wurde", () => {
  const body = `a <@${ADA_ID}> b <#${DEV_ID}> c <@channel><@here>`;
  const parts = splitMentions(body);
  assert.equal(parts.map((part) => (part.kind === "text" ? part.text : mentionToken(part))).join(""), body);
});

test("eine Kennung in Code bleibt auch beim Bearbeiten stehen: Unverändert gespeichert ist es derselbe Text", () => {
  const body = `<@${ADA_ID}> schrieb \`<@${ADA_ID}>\` und\n\`\`\`\n<#${DEV_ID}> <@here>\n\`\`\``;
  const decoded = decodeMentions(body, [{ id: ADA_ID, name: "Ada Lovelace" }], () => "entwicklung");
  assert.equal(decoded.text, `@Ada Lovelace schrieb \`<@${ADA_ID}>\` und\n\`\`\`\n<#${DEV_ID}> <@here>\n\`\`\``);
  assert.deepEqual(decoded.picks, [ADA]);
  assert.equal(encodeMentions(decoded.text, decoded.picks, true), body);
});

test("von der Auswahl bleibt, was noch im Text steht", () => {
  assert.deepEqual(usedPicks("Hallo @Ada Lovelace", [ADA, DEV]), [ADA]);
  assert.deepEqual(usedPicks("Hallo @Ada Lovelac", [ADA]), []);
  assert.deepEqual(usedPicks("#entwicklung", [ADA, DEV]), [DEV]);
  assert.deepEqual(withPick([ADA], ADA), [ADA]);
  assert.deepEqual(withPick([ADA], DEV), [ADA, DEV]);
  assert.equal(pickText(ADA), "@Ada Lovelace");
  assert.equal(pickText(DEV), "#entwicklung");
});

test("unter einem Namen gilt, wer zuletzt gewählt wurde", () => {
  const other = { kind: "member", id: ANNA_ID, name: "Ada Lovelace" };
  // Der Name wurde gelöscht und neu gewählt: Gemeint ist die zweite Person, und die erste bleibt nicht gemerkt.
  assert.deepEqual(withPick([ADA, DEV], other), [DEV, other]);
  assert.equal(encodeMentions("@Ada Lovelace", withPick([ADA], other), false), `<@${ANNA_ID}>`);
  // Ein Channel und ein Mitglied gleichen Namens stehen unter verschiedenen Zeichen.
  const channel = { kind: "channel", id: DEV_ID, name: "Ada Lovelace" };
  assert.deepEqual(withPick([ADA], channel), [ADA, channel]);
});

function trigger(text) {
  return triggerAt(text, text.length);
}

test("@, # und : am Anfang eines Worts öffnen eine Auswahlliste", () => {
  assert.deepEqual(trigger("Hallo @ad"), { kind: "member", query: "ad", start: 6, end: 9 });
  assert.deepEqual(trigger("@"), { kind: "member", query: "", start: 0, end: 1 });
  assert.deepEqual(trigger("siehe #ent"), { kind: "channel", query: "ent", start: 6, end: 10 });
  assert.deepEqual(trigger("gut :lach"), { kind: "emoji", query: "lach", start: 4, end: 9 });
  assert.deepEqual(trigger("Zeile\n@ad"), { kind: "member", query: "ad", start: 6, end: 9 });
});

test("mitten im Wort, nach einem Leerzeichen oder in einer anderen Zeile öffnet sich nichts", () => {
  for (const text of ["post@ad", "12:30", "@ ad", "# x", "kein Zeichen", "@ada\nweiter", "", "a:b"]) {
    assert.equal(trigger(text), null, text);
  }
});

test("ein Name darf aus zwei Wörtern bestehen; nach einem fertigen Wort endet die Suche", () => {
  assert.deepEqual(trigger("@Ada Lo")?.query, "Ada Lo");
  assert.equal(trigger("@Ada "), null, "eben eingesetzt: Die Liste öffnet nicht gleich wieder");
  assert.equal(trigger("@Ada Lovelace schreibt"), null);
  assert.equal(trigger("#zwei wörter"), null);
});

test("ein Emoji sucht erst ab zwei Zeichen und nur nach Wörtern", () => {
  assert.equal(trigger(":"), null);
  assert.equal(trigger(":D"), null);
  assert.equal(trigger("Notiz: a"), null);
  assert.deepEqual(trigger(":+1")?.query, "+1");
  assert.equal(trigger(":la)"), null);
});

test("die Schreibmarke entscheidet, nicht das Ende des Textes", () => {
  assert.deepEqual(triggerAt("Hallo @ad und mehr", 9), { kind: "member", query: "ad", start: 6, end: 9 });
  assert.equal(triggerAt("Hallo @ad und mehr", 5), null);
});

test("ein / als erstes Zeichen öffnet die Commands, bis ein Leerraum folgt", () => {
  assert.deepEqual(trigger("/"), { kind: "command", query: "", start: 0, end: 1 });
  assert.deepEqual(trigger("/top"), { kind: "command", query: "top", start: 0, end: 4 });
  assert.equal(trigger("/topic neu"), null);
  assert.equal(trigger("//kein Command"), null);
  assert.equal(trigger(" /top"), null);
  assert.equal(trigger("a/b"), null);
  // Hinter dem Command suchen die Argumente wie überall.
  assert.deepEqual(trigger("/invite @ad")?.kind, "member");
});

test("die Auswahl ersetzt das Getippte, und dahinter geht es mit einem Leerzeichen weiter", () => {
  assert.deepEqual(insertAt("Hallo @ad", { start: 6, end: 9 }, "@Ada"), { text: "Hallo @Ada ", caret: 11 });
  assert.deepEqual(insertAt("Hallo @ad, du", { start: 6, end: 9 }, "@Ada"), { text: "Hallo @Ada , du", caret: 11 });
  // Steht schon ein Leerzeichen dahinter, kommt kein zweites.
  assert.deepEqual(insertAt("Hallo @ad du", { start: 6, end: 9 }, "@Ada"), { text: "Hallo @Ada du", caret: 11 });
  assert.deepEqual(insertAt("/top", { start: 0, end: 4 }, "/topic"), { text: "/topic ", caret: 7 });
});

test("was mit / beginnt, ist ein Command; // leitet einen Text ein, der mit / beginnt", () => {
  assert.deepEqual(submissionOf("/topic Neu"), { kind: "command", text: "/topic Neu" });
  assert.deepEqual(submissionOf("//topic ist kein Command"), { kind: "message", body: "/topic ist kein Command" });
  assert.deepEqual(submissionOf("a/b"), { kind: "message", body: "a/b" });
  assert.deepEqual(submissionOf(" /eingerückt"), { kind: "message", body: " /eingerückt" });
});

test("der Name eines Commands endet am ersten Leerraum und kennt keine Großschreibung", () => {
  assert.equal(commandName("/topic Neu"), "topic");
  assert.equal(commandName("/ME winkt"), "me");
  assert.equal(commandName("/shrug"), "shrug");
  assert.equal(commandName("/"), "");
  assert.equal(commandName("kein Command"), "");
});

test("Kennungen trägt ein Command nur, wo seine Argumente Mitglieder und Channels nennen", () => {
  const commands = [
    { name: "invite", mentions: true },
    { name: "topic", mentions: false },
  ];
  const typed = "/topic Fragen an @Ada, sonst @here";
  const encoded = encodeMentions(typed, [ANNA], true);
  assert.equal(commandText(typed, encoded, commands), typed);
  assert.equal(commandText("/TOPIC @here", "/TOPIC <@here>", commands), "/TOPIC @here");
  assert.equal(commandText("/invite @Ada", `/invite <@${ANNA_ID}>`, commands), `/invite <@${ANNA_ID}>`);
  // Was die Liste nicht kennt (noch nicht geladen, ein Tippfehler), geht mit Kennungen hinaus: Der Server entscheidet.
  assert.equal(commandText("/einladen @Ada", `/einladen <@${ANNA_ID}>`, commands), `/einladen <@${ANNA_ID}>`);
  assert.equal(commandText("/invite @Ada", `/invite <@${ANNA_ID}>`, []), `/invite <@${ANNA_ID}>`);
});
