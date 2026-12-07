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

test("a text splits into text and the IDs in it", () => {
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

test("what is not an ID stays text", () => {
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

test("names from the picks become IDs on send", () => {
  assert.equal(
    encodeMentions("Hallo @Ada Lovelace, siehe #entwicklung.", [ADA, DEV], false),
    `Hallo <@${ADA_ID}>, siehe <#${DEV_ID}>.`,
  );
  assert.equal(encodeMentions("@Ada Lovelace @Ada Lovelace", [ADA], false), `<@${ADA_ID}> <@${ADA_ID}>`);
});

test("the longer name takes precedence over the shorter one contained in it", () => {
  assert.equal(encodeMentions("@Ada Lovelace und @Ada", [ANNA, ADA], false), `<@${ADA_ID}> und <@${ANNA_ID}>`);
});

test("a name counts only as a whole word and not inside an address", () => {
  assert.equal(encodeMentions("@Adam", [ANNA], false), "@Adam");
  assert.equal(encodeMentions("post@Ada", [ANNA], false), "post@Ada");
  assert.equal(encodeMentions("(@Ada)", [ANNA], false), `(<@${ANNA_ID}>)`);
  assert.equal(encodeMentions("@Ada's", [ANNA], false), `<@${ANNA_ID}>'s`);
  assert.equal(encodeMentions("c#entwicklung", [DEV], false), "c#entwicklung");
});

test("whoever nobody picked stays text: names are not unique", () => {
  assert.equal(encodeMentions("Hallo @Ada", [], false), "Hallo @Ada");
  assert.equal(encodeMentions("#entwicklung", [], false), "#entwicklung");
});

test("@channel and @here become IDs only where the person may use them", () => {
  assert.equal(encodeMentions("@channel und @here!", [], true), "<@channel> und <@here>!");
  assert.equal(encodeMentions("@channel und @here!", [], false), "@channel und @here!");
  assert.equal(encodeMentions("@channels @hereby x@here", [], true), "@channels @hereby x@here");
});

test("for editing, IDs become names again, and the picks come along", () => {
  const body = `Hallo <@${ADA_ID}>, siehe <#${DEV_ID}> <@channel> <@${ADA_ID}>`;
  const decoded = decodeMentions(body, [{ id: ADA_ID, name: "Ada Lovelace" }], (id) =>
    id === DEV_ID ? "entwicklung" : null,
  );
  assert.equal(decoded.text, "Hallo @Ada Lovelace, siehe #entwicklung @channel @Ada Lovelace");
  assert.deepEqual(decoded.picks, [ADA, DEV]);
  assert.equal(encodeMentions(decoded.text, decoded.picks, true), body);
});

test("an ID without a known name stays and goes out again unchanged", () => {
  const body = `<@${ADA_ID}> <#${DEV_ID}>`;
  const decoded = decodeMentions(body, [{ id: ADA_ID, name: "" }], () => null);
  assert.deepEqual(decoded, { text: body, picks: [] });
  assert.equal(encodeMentions(decoded.text, decoded.picks, false), body);
});

test("in code, what was typed stays: the history shows no names for IDs there", () => {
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
  // Two backticks only close two; a single one in between belongs to the code.
  assert.equal(encodeMentions("``a ` @Ada`` @Ada", [ANNA], false), `\`\`a \` @Ada\`\` ${anna}`);
  // A backtick without a counterpart is text, and inline code does not reach across a blank line.
  assert.equal(encodeMentions("`offen @Ada", [ANNA], false), `\`offen ${anna}`);
  assert.equal(encodeMentions("`a\n\n@Ada `b", [ANNA], false), `\`a\n\n${anna} \`b`);
  // A fence that nobody closes reaches to the end; tildes only close tildes.
  assert.equal(encodeMentions("```js\n@here", [], true), "```js\n@here");
  assert.equal(
    encodeMentions("~~~\n@here\n```\n@here\n~~~~\n@here", [], true),
    "~~~\n@here\n```\n@here\n~~~~\n<@here>",
  );
  // Three backticks in the middle of a line are not a fence.
  assert.equal(encodeMentions("text ``` @Ada", [ANNA], false), `text \`\`\` ${anna}`);
  // A fence can also be on the line of a list item or quote; its content is then indented like that of the container.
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
  // An open fence ends with its container: what follows the quote or the list item is text again. A blank line ends
  // a quote, but not a list item.
  assert.equal(encodeMentions("> ```\n> code\n@Ada", [ANNA], false), `> \`\`\`\n> code\n${anna}`);
  assert.equal(encodeMentions("> ```\n> code\n\n@Ada", [ANNA], false), `> \`\`\`\n> code\n\n${anna}`);
  assert.equal(encodeMentions("- ```\n@Ada", [ANNA], false), `- \`\`\`\n${anna}`);
  assert.equal(encodeMentions("- ```\n  code\n\n  @Ada\n@Ada", [ANNA], false), `- \`\`\`\n  code\n\n  @Ada\n${anna}`);
  assert.equal(encodeMentions("> > ```\n> > @Ada\n> @Ada", [ANNA], false), `> > \`\`\`\n> > @Ada\n> ${anna}`);
  // A fence on its own line below the list item belongs to it: indented by four columns it is a fence there, and if
  // open it ends with the item.
  assert.equal(
    encodeMentions("1. Bauen:\n\n    ```sh\n    git log --author=@here\n\n    make\n    ```\n@here", [], true),
    "1. Bauen:\n\n    ```sh\n    git log --author=@here\n\n    make\n    ```\n<@here>",
  );
  assert.equal(
    encodeMentions("- erstens\n  ```\n  @Ada\n- zweitens @Ada", [ANNA], false),
    `- erstens\n  \`\`\`\n  @Ada\n- zweitens ${anna}`,
  );
  // What only its indentation makes code is code too.
  assert.equal(encodeMentions("    @Ada\n\n@Ada", [ANNA], false), `    @Ada\n\n${anna}`);
  // A text that cannot be rendered as Markdown is shown as text: then nothing in it is code either.
  const deep = "- ".repeat(MARKDOWN_DEPTH_MAX);
  assert.equal(encodeMentions(`${deep}\`@Ada\``, [ANNA], false), `${deep}\`${anna}\``);
  const long = "x".repeat(MARKDOWN_LENGTH_MAX);
  assert.equal(encodeMentions(`\`@Ada\` ${long}`, [ANNA], false), `\`${anna}\` ${long}`);
  // Inside a fence, a list item line is code and closes nothing; neither does a line indented further.
  assert.equal(encodeMentions("```\n- ```\n@Ada\n```\n@Ada", [ANNA], false), `\`\`\`\n- \`\`\`\n@Ada\n\`\`\`\n${anna}`);
  assert.equal(
    encodeMentions("```\ntext\n    ```\n@Ada\n```\n@Ada", [ANNA], false),
    `\`\`\`\ntext\n    \`\`\`\n@Ada\n\`\`\`\n${anna}`,
  );
  // Indented by four spaces, it is not a fence that would reach to the end of the text.
  assert.equal(encodeMentions("      ```\n@Ada", [ANNA], false), `      \`\`\`\n${anna}`);
  assert.equal(encodeMentions("Hallo\n    ``` @Ada bitte", [ANNA], false), `Hallo\n    \`\`\` ${anna} bitte`);
  // A dash or a number without a space after it does not start a list.
  assert.equal(encodeMentions("-``` @Ada", [ANNA], false), `-\`\`\` ${anna}`);
  // An escaped backtick is a character and does not start code; an escaped backslash escapes nothing.
  assert.equal(encodeMentions("\\`@Ada\\`", [ANNA], false), `\\\`${anna}\\\``);
  assert.equal(encodeMentions("\\\\`@Ada`", [ANNA], false), "\\\\`@Ada`");
  // Three backslashes: an escaped backslash and an escaped backtick. The second backtick stays without a counterpart.
  assert.equal(encodeMentions("\\\\\\`@Ada` @Ada", [ANNA], false), `\\\\\\\`${anna}\` ${anna}`);
  // In code a backslash has no effect: the backtick after it closes.
  assert.equal(encodeMentions("`a\\` @Ada", [ANNA], false), `\`a\\\` ${anna}`);
});

test("a character in a name that just became an ID does not start a second one", () => {
  const odd = { kind: "member", id: ADA_ID, name: "Ada @here" };
  assert.equal(encodeMentions("@Ada @here und @here", [odd], true), `<@${ADA_ID}> und <@here>`);
  const channel = { kind: "channel", id: DEV_ID, name: "a#b" };
  assert.equal(encodeMentions("#a#b", [channel, { kind: "channel", id: ANNA_ID, name: "b" }], false), `<#${DEV_ID}>`);
});

test("an ID appears in the text as it was read", () => {
  const body = `a <@${ADA_ID}> b <#${DEV_ID}> c <@channel><@here>`;
  const parts = splitMentions(body);
  assert.equal(parts.map((part) => (part.kind === "text" ? part.text : mentionToken(part))).join(""), body);
});

test("an ID in code stays when editing too: saved unchanged, it is the same text", () => {
  const body = `<@${ADA_ID}> schrieb \`<@${ADA_ID}>\` und\n\`\`\`\n<#${DEV_ID}> <@here>\n\`\`\``;
  const decoded = decodeMentions(body, [{ id: ADA_ID, name: "Ada Lovelace" }], () => "entwicklung");
  assert.equal(decoded.text, `@Ada Lovelace schrieb \`<@${ADA_ID}>\` und\n\`\`\`\n<#${DEV_ID}> <@here>\n\`\`\``);
  assert.deepEqual(decoded.picks, [ADA]);
  assert.equal(encodeMentions(decoded.text, decoded.picks, true), body);
});

test("of the picks, what is still in the text remains", () => {
  assert.deepEqual(usedPicks("Hallo @Ada Lovelace", [ADA, DEV]), [ADA]);
  assert.deepEqual(usedPicks("Hallo @Ada Lovelac", [ADA]), []);
  assert.deepEqual(usedPicks("#entwicklung", [ADA, DEV]), [DEV]);
  assert.deepEqual(withPick([ADA], ADA), [ADA]);
  assert.deepEqual(withPick([ADA], DEV), [ADA, DEV]);
  assert.equal(pickText(ADA), "@Ada Lovelace");
  assert.equal(pickText(DEV), "#entwicklung");
});

test("under one name, whoever was picked last applies", () => {
  const other = { kind: "member", id: ANNA_ID, name: "Ada Lovelace" };
  // The name was deleted and picked again: the second person is meant, and the first is not remembered.
  assert.deepEqual(withPick([ADA, DEV], other), [DEV, other]);
  assert.equal(encodeMentions("@Ada Lovelace", withPick([ADA], other), false), `<@${ANNA_ID}>`);
  // A channel and a member with the same name have different prefixes.
  const channel = { kind: "channel", id: DEV_ID, name: "Ada Lovelace" };
  assert.deepEqual(withPick([ADA], channel), [ADA, channel]);
});

function trigger(text) {
  return triggerAt(text, text.length);
}

test("@, # and : at the start of a word open a suggestion list", () => {
  assert.deepEqual(trigger("Hallo @ad"), { kind: "member", query: "ad", start: 6, end: 9 });
  assert.deepEqual(trigger("@"), { kind: "member", query: "", start: 0, end: 1 });
  assert.deepEqual(trigger("siehe #ent"), { kind: "channel", query: "ent", start: 6, end: 10 });
  assert.deepEqual(trigger("gut :lach"), { kind: "emoji", query: "lach", start: 4, end: 9 });
  assert.deepEqual(trigger("Zeile\n@ad"), { kind: "member", query: "ad", start: 6, end: 9 });
});

test("in the middle of a word, after a space or on another line nothing opens", () => {
  for (const text of ["post@ad", "12:30", "@ ad", "# x", "kein Zeichen", "@ada\nweiter", "", "a:b"]) {
    assert.equal(trigger(text), null, text);
  }
});

test("a name may consist of two words; after a finished word the search ends", () => {
  assert.deepEqual(trigger("@Ada Lo")?.query, "Ada Lo");
  assert.equal(trigger("@Ada "), null, "just inserted: the list does not reopen right away");
  assert.equal(trigger("@Ada Lovelace schreibt"), null);
  assert.equal(trigger("#zwei wörter"), null);
});

test("an emoji search starts only at two characters and only for words", () => {
  assert.equal(trigger(":"), null);
  assert.equal(trigger(":D"), null);
  assert.equal(trigger("Notiz: a"), null);
  assert.deepEqual(trigger(":+1")?.query, "+1");
  assert.equal(trigger(":la)"), null);
});

test("the caret decides, not the end of the text", () => {
  assert.deepEqual(triggerAt("Hallo @ad und mehr", 9), { kind: "member", query: "ad", start: 6, end: 9 });
  assert.equal(triggerAt("Hallo @ad und mehr", 5), null);
});

test("a / as the first character opens the commands until whitespace follows", () => {
  assert.deepEqual(trigger("/"), { kind: "command", query: "", start: 0, end: 1 });
  assert.deepEqual(trigger("/top"), { kind: "command", query: "top", start: 0, end: 4 });
  assert.equal(trigger("/topic neu"), null);
  assert.equal(trigger("//kein Command"), null);
  assert.equal(trigger(" /top"), null);
  assert.equal(trigger("a/b"), null);
  // After the command, the arguments search as everywhere else.
  assert.deepEqual(trigger("/invite @ad")?.kind, "member");
});

test("the pick replaces what was typed, and a space follows it", () => {
  assert.deepEqual(insertAt("Hallo @ad", { start: 6, end: 9 }, "@Ada"), { text: "Hallo @Ada ", caret: 11 });
  assert.deepEqual(insertAt("Hallo @ad, du", { start: 6, end: 9 }, "@Ada"), { text: "Hallo @Ada , du", caret: 11 });
  // If a space already follows, no second one is added.
  assert.deepEqual(insertAt("Hallo @ad du", { start: 6, end: 9 }, "@Ada"), { text: "Hallo @Ada du", caret: 11 });
  assert.deepEqual(insertAt("/top", { start: 0, end: 4 }, "/topic"), { text: "/topic ", caret: 7 });
});

test("what starts with / is a command; // introduces a text that starts with /", () => {
  assert.deepEqual(submissionOf("/topic Neu"), { kind: "command", text: "/topic Neu" });
  assert.deepEqual(submissionOf("//topic ist kein Command"), { kind: "message", body: "/topic ist kein Command" });
  assert.deepEqual(submissionOf("a/b"), { kind: "message", body: "a/b" });
  assert.deepEqual(submissionOf(" /eingerückt"), { kind: "message", body: " /eingerückt" });
});

test("the name of a command ends at the first whitespace and ignores case", () => {
  assert.equal(commandName("/topic Neu"), "topic");
  assert.equal(commandName("/ME winkt"), "me");
  assert.equal(commandName("/shrug"), "shrug");
  assert.equal(commandName("/"), "");
  assert.equal(commandName("kein Command"), "");
});

test("a command carries IDs only where its arguments name members and channels", () => {
  const commands = [
    { name: "invite", mentions: true },
    { name: "topic", mentions: false },
  ];
  const typed = "/topic Fragen an @Ada, sonst @here";
  const encoded = encodeMentions(typed, [ANNA], true);
  assert.equal(commandText(typed, encoded, commands), typed);
  assert.equal(commandText("/TOPIC @here", "/TOPIC <@here>", commands), "/TOPIC @here");
  assert.equal(commandText("/invite @Ada", `/invite <@${ANNA_ID}>`, commands), `/invite <@${ANNA_ID}>`);
  // What the list does not know (not loaded yet, a typo) goes out with IDs: the server decides.
  assert.equal(commandText("/einladen @Ada", `/einladen <@${ANNA_ID}>`, commands), `/einladen <@${ANNA_ID}>`);
  assert.equal(commandText("/invite @Ada", `/invite <@${ANNA_ID}>`, []), `/invite <@${ANNA_ID}>`);
});
