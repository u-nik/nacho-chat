import assert from "node:assert/strict";
import test from "node:test";
import { MARKDOWN_DEPTH_MAX, MARKDOWN_LENGTH_MAX } from "../../src/constants/chat.ts";
import { codeReader } from "../../src/lib/markdown-syntax.ts";
import {
  changeOf,
  channelLookups,
  commandName,
  commandText,
  copiedMentions,
  decodedMentions,
  decodeMentions as decodeMentionsOf,
  encodeMentions as encodeMentionsOf,
  insertAt,
  insertMention,
  isSettled,
  mentionedGroups,
  mentionedMembers,
  mentionToken,
  NO_MENTIONS,
  pickText,
  placePicks,
  referencedChannels,
  splitMentions,
  submissionOf,
  trackMentions,
  triggerAt,
} from "../../src/lib/mentions.ts";

const codeIn = codeReader(true);
const encodeMentions = (text, ranges, broadcast) => encodeMentionsOf(text, ranges, broadcast, codeIn);
const decodeMentions = (body, members, channelName, codeOf = codeIn, ...known) =>
  decodeMentionsOf(body, members, channelName, codeOf, ...known);

const ADA_ID = "11111111-1111-4111-8111-111111111111";
const ANNA_ID = "22222222-2222-4222-8222-222222222222";
const DEV_ID = "33333333-3333-4333-8333-333333333333";
const ADA = { kind: "member", id: ADA_ID, name: "Ada Lovelace" };
const ANNA = { kind: "member", id: ANNA_ID, name: "Ada" };
const DEV = { kind: "channel", id: DEV_ID, name: "entwicklung" };
const DESIGN_ID = "44444444-4444-4444-8444-444444444444";
const DESIGN = { kind: "group", id: DESIGN_ID, name: "design-team" };

// The text as it goes out when the picks stand at their names, as a draft of an older version reads them.
function encode(text, picks, broadcast) {
  return encodeMentions(text, placePicks(text, picks), broadcast);
}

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

test("a group is <@&ID> in the text: shown and typed by its handle with @", () => {
  assert.deepEqual(splitMentions(`An <@&${DESIGN_ID}> und <@${ADA_ID}>`), [
    { kind: "text", text: "An " },
    { kind: "group", id: DESIGN_ID },
    { kind: "text", text: " und " },
    { kind: "member", id: ADA_ID },
  ]);
  assert.equal(mentionToken({ kind: "group", id: DESIGN_ID }), `<@&${DESIGN_ID}>`);
  assert.equal(pickText(DESIGN), "@design-team");
  assert.equal(
    encodeMentions(
      "@design-team und @Ada",
      [
        { ...DESIGN, at: 0 },
        { ...ANNA, at: 17 },
      ],
      false,
    ),
    `<@&${DESIGN_ID}> und <@${ANNA_ID}>`,
  );
  assert.equal(encodeMentions("`@design-team`", [{ ...DESIGN, at: 1 }], false), "`@design-team`");
  assert.deepEqual(mentionedGroups(`Hallo <@&${DESIGN_ID}>!`, [{ ...DESIGN, at: 6 }]), [
    { id: DESIGN_ID, handle: "design-team" },
  ]);
  for (const text of ["<@&design>", `<@& ${DESIGN_ID}>`, `<&${DESIGN_ID}>`]) {
    assert.deepEqual(splitMentions(text), [{ kind: "text", text }], text);
  }
});

test("for editing, a group becomes its handle again; one the message does not name stays an ID", () => {
  const unknownGroup = "55555555-5555-4555-8555-555555555555";
  const body = `<@&${DESIGN_ID}> und <@&${unknownGroup}>`;
  const decoded = decodeMentions(body, [], () => null, undefined, [{ id: DESIGN_ID, handle: "design-team" }]);
  assert.equal(decoded.text, `@design-team und <@&${unknownGroup}>`);
  assert.deepEqual(decoded.ranges, [{ ...DESIGN, at: 0 }]);
  assert.equal(encodeMentions(decoded.text, decoded.ranges, false), body);
  assert.deepEqual(decodeMentions(body, [], () => null).ranges, [], "without the groups, nothing is known");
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
    encode("Hallo @Ada Lovelace, siehe #entwicklung.", [ADA, DEV], false),
    `Hallo <@${ADA_ID}>, siehe <#${DEV_ID}>.`,
  );
  assert.equal(encode("@Ada Lovelace @Ada Lovelace", [ADA], false), `<@${ADA_ID}> <@${ADA_ID}>`);
});

test("the longer name takes precedence over the shorter one contained in it", () => {
  assert.equal(encode("@Ada Lovelace und @Ada", [ANNA, ADA], false), `<@${ADA_ID}> und <@${ANNA_ID}>`);
});

test("between two dollar signs each, a name is a mention only where the Space has no formulas", () => {
  const text = "$$@Ada Lovelace$$";
  const named = `$$<@${ADA_ID}>$$`;
  const ranges = placePicks(text, [ADA]);
  assert.equal(encodeMentionsOf(text, ranges, false, codeReader(true)), text);
  assert.equal(encodeMentionsOf(text, ranges, false, codeReader(false)), named);

  const members = [{ id: ADA_ID, name: ADA.name }];
  assert.equal(decodeMentionsOf(named, members, () => null, codeReader(true)).text, named);
  assert.equal(decodeMentionsOf(named, members, () => null, codeReader(false)).text, text);
});

test("a name counts only as a whole word and not inside an address", () => {
  assert.equal(encode("@Adam", [ANNA], false), "@Adam");
  assert.equal(encode("post@Ada", [ANNA], false), "post@Ada");
  assert.equal(encode("(@Ada)", [ANNA], false), `(<@${ANNA_ID}>)`);
  assert.equal(encode("@Ada's", [ANNA], false), `<@${ANNA_ID}>'s`);
  assert.equal(encode("c#entwicklung", [DEV], false), "c#entwicklung");
});

test("whoever nobody picked stays text: names are not unique", () => {
  assert.equal(encode("Hallo @Ada", [], false), "Hallo @Ada");
  assert.equal(encode("#entwicklung", [], false), "#entwicklung");
});

test("@channel and @here become IDs only where the person may use them", () => {
  assert.equal(encode("@channel und @here!", [], true), "<@channel> und <@here>!");
  assert.equal(encode("@channel und @here!", [], false), "@channel und @here!");
  assert.equal(encode("@channels @hereby x@here", [], true), "@channels @hereby x@here");
});

test("for editing, IDs become names again, each with its place", () => {
  const body = `Hallo <@${ADA_ID}>, siehe <#${DEV_ID}> <@channel> <@${ADA_ID}>`;
  const decoded = decodeMentions(body, [{ id: ADA_ID, name: "Ada Lovelace" }], (id) =>
    id === DEV_ID ? "entwicklung" : null,
  );
  assert.equal(decoded.text, "Hallo @Ada Lovelace, siehe #entwicklung @channel @Ada Lovelace");
  assert.deepEqual(decoded.ranges, [
    { ...ADA, at: 6 },
    { ...DEV, at: 27 },
    { ...ADA, at: 49 },
  ]);
  assert.equal(encodeMentions(decoded.text, decoded.ranges, true), body);
  assert.deepEqual(decodedMentions(decoded).known, [ADA, DEV]);
});

test("an ID without a known name stays and goes out again unchanged", () => {
  const body = `<@${ADA_ID}> <#${DEV_ID}>`;
  const decoded = decodeMentions(body, [{ id: ADA_ID, name: "" }], () => null);
  assert.deepEqual(decoded, { text: body, ranges: [] });
  assert.equal(encodeMentions(decoded.text, decoded.ranges, false), body);
});

test("in code, what was typed stays: the history shows no names for IDs there", () => {
  const anna = `<@${ANNA_ID}>`;
  assert.equal(
    encode("Im Skript steht `notify('@here')`, also @here", [], true),
    "Im Skript steht `notify('@here')`, also <@here>",
  );
  assert.equal(encode("`@Ada` und @Ada", [ANNA], false), `\`@Ada\` und ${anna}`);
  assert.equal(
    encode("```\n@Ada in #entwicklung\n```\n@Ada", [ANNA, DEV], false),
    `\`\`\`\n@Ada in #entwicklung\n\`\`\`\n${anna}`,
  );
  // Two backticks only close two; a single one in between belongs to the code.
  assert.equal(encode("``a ` @Ada`` @Ada", [ANNA], false), `\`\`a \` @Ada\`\` ${anna}`);
  // A backtick without a counterpart is text, and inline code does not reach across a blank line.
  assert.equal(encode("`offen @Ada", [ANNA], false), `\`offen ${anna}`);
  assert.equal(encode("`a\n\n@Ada `b", [ANNA], false), `\`a\n\n${anna} \`b`);
  // A fence that nobody closes reaches to the end; tildes only close tildes.
  assert.equal(encode("```js\n@here", [], true), "```js\n@here");
  assert.equal(encode("~~~\n@here\n```\n@here\n~~~~\n@here", [], true), "~~~\n@here\n```\n@here\n~~~~\n<@here>");
  // Three backticks in the middle of a line are not a fence.
  assert.equal(encode("text ``` @Ada", [ANNA], false), `text \`\`\` ${anna}`);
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
      encode(`${open}\n${inside}@Ada\n${close}\n@Ada`, [ANNA], false),
      `${open}\n${inside}@Ada\n${close}\n${anna}`,
      open,
    );
  }
  // An open fence ends with its container: what follows the quote or the list item is text again. A blank line ends
  // a quote, but not a list item.
  assert.equal(encode("> ```\n> code\n@Ada", [ANNA], false), `> \`\`\`\n> code\n${anna}`);
  assert.equal(encode("> ```\n> code\n\n@Ada", [ANNA], false), `> \`\`\`\n> code\n\n${anna}`);
  assert.equal(encode("- ```\n@Ada", [ANNA], false), `- \`\`\`\n${anna}`);
  assert.equal(encode("- ```\n  code\n\n  @Ada\n@Ada", [ANNA], false), `- \`\`\`\n  code\n\n  @Ada\n${anna}`);
  assert.equal(encode("> > ```\n> > @Ada\n> @Ada", [ANNA], false), `> > \`\`\`\n> > @Ada\n> ${anna}`);
  // A fence on its own line below the list item belongs to it: indented by four columns it is a fence there, and if
  // open it ends with the item.
  assert.equal(
    encode("1. Bauen:\n\n    ```sh\n    git log --author=@here\n\n    make\n    ```\n@here", [], true),
    "1. Bauen:\n\n    ```sh\n    git log --author=@here\n\n    make\n    ```\n<@here>",
  );
  assert.equal(
    encode("- erstens\n  ```\n  @Ada\n- zweitens @Ada", [ANNA], false),
    `- erstens\n  \`\`\`\n  @Ada\n- zweitens ${anna}`,
  );
  // What only its indentation makes code is code too.
  assert.equal(encode("    @Ada\n\n@Ada", [ANNA], false), `    @Ada\n\n${anna}`);
  // A text that cannot be rendered as Markdown is shown as text: then nothing in it is code either.
  const deep = "- ".repeat(MARKDOWN_DEPTH_MAX);
  assert.equal(encode(`${deep}\`@Ada\``, [ANNA], false), `${deep}\`${anna}\``);
  const long = "x".repeat(MARKDOWN_LENGTH_MAX);
  assert.equal(encode(`\`@Ada\` ${long}`, [ANNA], false), `\`${anna}\` ${long}`);
  // Inside a fence, a list item line is code and closes nothing; neither does a line indented further.
  assert.equal(encode("```\n- ```\n@Ada\n```\n@Ada", [ANNA], false), `\`\`\`\n- \`\`\`\n@Ada\n\`\`\`\n${anna}`);
  assert.equal(
    encode("```\ntext\n    ```\n@Ada\n```\n@Ada", [ANNA], false),
    `\`\`\`\ntext\n    \`\`\`\n@Ada\n\`\`\`\n${anna}`,
  );
  // Indented by four spaces, it is not a fence that would reach to the end of the text.
  assert.equal(encode("      ```\n@Ada", [ANNA], false), `      \`\`\`\n${anna}`);
  assert.equal(encode("Hallo\n    ``` @Ada bitte", [ANNA], false), `Hallo\n    \`\`\` ${anna} bitte`);
  // A dash or a number without a space after it does not start a list.
  assert.equal(encode("-``` @Ada", [ANNA], false), `-\`\`\` ${anna}`);
  // An escaped backtick is a character and does not start code; an escaped backslash escapes nothing.
  assert.equal(encode("\\`@Ada\\`", [ANNA], false), `\\\`${anna}\\\``);
  assert.equal(encode("\\\\`@Ada`", [ANNA], false), "\\\\`@Ada`");
  // Three backslashes: an escaped backslash and an escaped backtick. The second backtick stays without a counterpart.
  assert.equal(encode("\\\\\\`@Ada` @Ada", [ANNA], false), `\\\\\\\`${anna}\` ${anna}`);
  // In code a backslash has no effect: the backtick after it closes.
  assert.equal(encode("`a\\` @Ada", [ANNA], false), `\`a\\\` ${anna}`);
});

test("a character in a name that just became an ID does not start a second one", () => {
  const odd = { kind: "member", id: ADA_ID, name: "Ada @here" };
  assert.equal(encode("@Ada @here und @here", [odd], true), `<@${ADA_ID}> und <@here>`);
  const channel = { kind: "channel", id: DEV_ID, name: "a#b" };
  assert.equal(encode("#a#b", [channel, { kind: "channel", id: ANNA_ID, name: "b" }], false), `<#${DEV_ID}>`);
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
  assert.deepEqual(decoded.ranges, [{ ...ADA, at: 0 }]);
  assert.equal(encodeMentions(decoded.text, decoded.ranges, true), body);
});

test("a name is the sign and the name", () => {
  assert.equal(pickText(ADA), "@Ada Lovelace");
  assert.equal(pickText(DEV), "#entwicklung");
});

test("picks stand at their names: the longest first, of the same name the first", () => {
  const twin = { kind: "member", id: DEV_ID, name: "Ada" };
  assert.deepEqual(placePicks("@Ada Lovelace und @Ada", [ANNA, ADA, twin]), [
    { ...ADA, at: 0 },
    { ...ANNA, at: 18 },
  ]);
  // Only what lies wholly in the span counts.
  assert.deepEqual(placePicks("@Ada und @Ada", [ANNA], 1), [{ ...ANNA, at: 9 }]);
  assert.deepEqual(placePicks("@Ada und @Ada", [ANNA], 0, 3), []);
});

// The field after typing: `edit` is the text with the caret marked by `|`.
function typed(mentions, before, edit) {
  const caret = edit.indexOf("|");
  const after = edit.replace("|", "");
  return { text: after, mentions: trackMentions(mentions, before, after, caret) };
}

const TWIN = { kind: "member", id: DEV_ID, name: "Ada" };
const TWINS = `<@${ANNA_ID}> und <@${DEV_ID}>`;

function twins() {
  const decoded = decodeMentions(TWINS, [ANNA, TWIN], () => null);
  return { text: decoded.text, mentions: decodedMentions(decoded) };
}

test("two people of the same name stay two people", () => {
  const field = twins();
  assert.equal(field.text, "@Ada und @Ada");
  assert.equal(encodeMentions(field.text, field.mentions.ranges, false), TWINS);
  // Text between them changes nothing about who is who.
  const edited = typed(field.mentions, field.text, "@Ada und auch| @Ada");
  assert.equal(encodeMentions(edited.text, edited.mentions.ranges, false), `<@${ANNA_ID}> und auch <@${DEV_ID}>`);
});

test("a name moves along with what is inserted or deleted before it, and stays with what happens after it", () => {
  const field = { text: "@Ada", mentions: { ranges: [{ ...ANNA, at: 0 }], known: [ANNA] } };
  const before = typed(field.mentions, field.text, "Hallo |@Ada");
  assert.deepEqual(before.mentions.ranges, [{ ...ANNA, at: 6 }]);
  const after = typed(before.mentions, before.text, "Hallo @Ada, wie geht's?|");
  assert.deepEqual(after.mentions.ranges, [{ ...ANNA, at: 6 }]);
  const deleted = typed(after.mentions, after.text, "Hal|@Ada, wie geht's?");
  assert.deepEqual(deleted.mentions.ranges, [{ ...ANNA, at: 3 }]);
});

test("a name whose text is changed loses its ID, and typing it again does not bring it back", () => {
  const field = { text: "@Ada!", mentions: { ranges: [{ ...ANNA, at: 0 }], known: [ANNA] } };
  const inside = typed(field.mentions, field.text, "@Ad|!");
  assert.deepEqual(inside.mentions.ranges, []);
  const again = typed(inside.mentions, inside.text, "@Ada|!");
  assert.equal(encodeMentions(again.text, again.mentions.ranges, false), "@Ada!");
  // The same for a letter typed into the middle of the name.
  assert.deepEqual(typed(field.mentions, field.text, "@Adxa|!").mentions.ranges, []);
});

test("which of two equal characters changed is told by the caret", () => {
  // `@Adaa`: deleting the second a belongs to the name, deleting the third does not.
  const field = { text: "@Adaa", mentions: { ranges: [{ ...ANNA, at: 0 }], known: [ANNA] } };
  assert.deepEqual(changeOf("@Adaa", "@Ada", 3), { start: 3, removed: 1, inserted: 0 });
  assert.deepEqual(typed(field.mentions, field.text, "@Ad|a").mentions.ranges, []);
  assert.deepEqual(typed(field.mentions, field.text, "@Ada|").mentions.ranges, [{ ...ANNA, at: 0 }]);
  // Without a caret that fits, the change is read from both ends.
  assert.deepEqual(changeOf("abc", "aXc", null), { start: 1, removed: 1, inserted: 1 });
});

test("a name cut and pasted elsewhere means the same person again, even next to a namesake", () => {
  const field = twins();
  const cut = typed(field.mentions, field.text, "@Ada und |");
  assert.deepEqual(cut.mentions.ranges, [{ ...ANNA, at: 0 }]);
  const pasted = typed(cut.mentions, cut.text, "Erst @Ada|, @Ada und ");
  assert.equal(encodeMentions(pasted.text, pasted.mentions.ranges, false), `Erst <@${DEV_ID}>, <@${ANNA_ID}> und `);
});

test("a copied name, pasted, means whom it meant where it was copied", () => {
  const field = twins();
  const copied = { text: field.text, mentions: copiedMentions(field.mentions, 0, 4) };
  const pasted = typed(copied.mentions, copied.text, "@Ada und @Ada @Ada|");
  assert.equal(encodeMentions(pasted.text, pasted.mentions.ranges, false), `${TWINS} <@${ANNA_ID}>`);
  // Copying what names nobody changes nothing.
  assert.equal(copiedMentions(field.mentions, 4, 8), field.mentions);
});

test("a name nobody picked stays text, even pasted", () => {
  const pasted = typed(NO_MENTIONS, "Hallo ", "Hallo @Ada|");
  assert.deepEqual(pasted.mentions.ranges, []);
});

test("an empty field forgets whom it named", () => {
  const field = twins();
  assert.equal(typed(field.mentions, field.text, "|").mentions, NO_MENTIONS);
});

test("a name counts only while it stands alone; its place is kept meanwhile", () => {
  const field = { text: "@Ada", mentions: { ranges: [{ ...ANNA, at: 0 }], known: [ANNA] } };
  const joined = typed(field.mentions, field.text, "@Adam|");
  assert.deepEqual(joined.mentions.ranges, [{ ...ANNA, at: 0 }]);
  assert.equal(encodeMentions(joined.text, joined.mentions.ranges, false), "@Adam");
  const apart = typed(joined.mentions, joined.text, "@Ada|");
  assert.equal(encodeMentions(apart.text, apart.mentions.ranges, false), `<@${ANNA_ID}>`);
});

test("what is picked from a list means whom it was picked for; what it replaces loses its ID", () => {
  const field = twins();
  // The second name is being typed anew: its last letter is gone, and the list offers another person.
  const typing = typed(field.mentions, field.text, "@Ada und @Ad|");
  const picked = insertMention(typing.mentions, typing.text, { start: 9, end: 12 }, "@Ada Lovelace", ADA);
  assert.equal(picked.text, "@Ada und @Ada Lovelace ");
  assert.equal(picked.caret, 23);
  assert.deepEqual(picked.mentions.ranges, [
    { ...ANNA, at: 0 },
    { ...ADA, at: 9 },
  ]);
  assert.deepEqual(picked.mentions.known[0], ADA);
  // Inserted before a name, it moves the name along.
  const before = insertMention(field.mentions, field.text, { start: 0, end: 0 }, "😀", null);
  assert.equal(encodeMentions(before.text, before.mentions.ranges, false), `😀 ${TWINS}`);
});

test("a name put in behind a word brings its space along and still means the member", () => {
  const field = { text: "Hallo", mentions: { ranges: [], known: [] } };
  const behind = insertMention(field.mentions, field.text, { start: 5, end: 5 }, " @Ada Lovelace", ADA);
  assert.equal(behind.text, "Hallo @Ada Lovelace ");
  assert.deepEqual(behind.mentions.ranges, [{ ...ADA, at: 6 }]);
  assert.equal(encodeMentions(behind.text, behind.mentions.ranges, false), `Hallo <@${ADA.id}> `);
});

test("the members a message names, with the names the field showed", () => {
  const field = twins();
  const body = encodeMentions(field.text, field.mentions.ranges, false);
  assert.deepEqual(mentionedMembers(body, field.mentions.ranges), [
    { id: ANNA_ID, name: "Ada" },
    { id: DEV_ID, name: "Ada" },
  ]);
  assert.deepEqual(mentionedMembers("`@Ada`", field.mentions.ranges), []);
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

test("a name already chosen opens no list, up to the caret; altered or typed by hand it does", () => {
  const text = "Danke @Anna Berg";
  const ranges = [{ kind: "member", id: ANNA_ID, name: "Anna Berg", at: 6 }];
  const atEnd = triggerAt(text, text.length);
  assert.deepEqual(atEnd, { kind: "member", query: "Anna Berg", start: 6, end: 16 });
  assert.equal(isSettled(text, ranges, atEnd), true);
  assert.equal(isSettled(text, ranges, triggerAt(text, 10)), true, "the caret inside the name");
  assert.equal(isSettled(text, [], atEnd), false, "typed by hand");
  const longer = "Danke @Anna Bergx";
  assert.equal(isSettled(longer, ranges, triggerAt(longer, longer.length)), false, "the name goes on");
  const channel = "siehe #allgemein";
  const channels = [{ kind: "conversation", id: DEV_ID, name: "allgemein", at: 6 }];
  assert.equal(isSettled(channel, channels, triggerAt(channel, channel.length)), true);
  const elsewhere = "#allgemein und #all";
  assert.equal(
    isSettled(
      elsewhere,
      channels.map((range) => ({ ...range, at: 0 })),
      trigger(elsewhere),
    ),
    false,
    "another place",
  );
});

test("@channel and @here written out open no list, with the caret in them; on the way there, and further, they do", () => {
  const settled = (text, caret = text.length) => isSettled(text, [], triggerAt(text, caret));
  assert.equal(settled("Deploy fertig @here"), true);
  assert.equal(settled("@channel"), true);
  assert.equal(settled("@here Deploy fertig", 3), true, "the caret inside the word");
  assert.equal(settled("@here Deploy fertig", 1), true, "the caret right behind the sign");
  assert.equal(settled("Deploy fertig @her"), false);
  assert.equal(settled("@herewa"), false);
  assert.equal(settled("@herewa", 3), false, "a longer word");
  assert.equal(settled("#here"), false, "a channel of that name");
});

test("a / as the first character opens the commands, and behind the name what the command offers", () => {
  assert.deepEqual(trigger("/"), { kind: "command", query: "", start: 0, end: 1 });
  assert.deepEqual(trigger("/top"), { kind: "command", query: "top", start: 0, end: 4 });
  assert.deepEqual(trigger("/pause "), { kind: "choice", command: "pause", query: "", start: 7, end: 7 });
  assert.deepEqual(trigger("/Pause mor"), { kind: "choice", command: "pause", query: "mor", start: 7, end: 10 });
  // Only the first argument: a list that opened within a sentence would get in the way.
  assert.equal(trigger("/topic neu und"), null);
  assert.equal(trigger("/topic neu "), null);
  assert.equal(triggerAt("/pause mor", 10, false), null, "a message being edited is no command");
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
  const encoded = encode(typed, [ANNA], true);
  assert.equal(commandText(typed, encoded, commands), typed);
  assert.equal(commandText("/TOPIC @here", "/TOPIC <@here>", commands), "/TOPIC @here");
  assert.equal(commandText("/invite @Ada", `/invite <@${ANNA_ID}>`, commands), `/invite <@${ANNA_ID}>`);
  // What the list does not know (not loaded yet, a typo) goes out with IDs: the server decides.
  assert.equal(commandText("/einladen @Ada", `/einladen <@${ANNA_ID}>`, commands), `/einladen <@${ANNA_ID}>`);
  assert.equal(commandText("/invite @Ada", `/invite <@${ANNA_ID}>`, []), `/invite <@${ANNA_ID}>`);
});

test("the channels a text refers to come once each and in the same order whatever the text's order", () => {
  const first = "11111111-1111-4111-8111-111111111111";
  const second = "22222222-2222-4222-8222-222222222222";
  assert.deepEqual(referencedChannels(`see <#${second}>, <#${first}> and <#${second}> again`), [first, second]);
  assert.deepEqual(referencedChannels(`<@${first}> is a member, not a channel`), []);
  assert.deepEqual(referencedChannels("no references"), []);
});

test("what the person's list does not know of a text's channels is looked up together, a page at a time", () => {
  const ids = ["a", "b", "c", "d", "e"];
  assert.deepEqual(channelLookups(ids, new Set(["b", "d"]), 100), [["a", "c", "e"]], "one call for the whole text");
  assert.deepEqual(channelLookups(ids, new Set(), 2), [["a", "b"], ["c", "d"], ["e"]]);
  assert.deepEqual(channelLookups(ids, new Set(ids), 100), [], "nothing to ask when the list knows all of them");
  assert.deepEqual(channelLookups([], new Set(), 100), []);
});

test("an emoji of the space is <:ID> in the text: for editing it becomes :name: while the space has it", () => {
  const PARROT_ID = "55555555-5555-4555-8555-555555555555";
  const body = `Hi <:${PARROT_ID}> <@${ADA_ID}>`;
  assert.deepEqual(splitMentions(body), [
    { kind: "text", text: "Hi " },
    { kind: "emoji", id: PARROT_ID },
    { kind: "text", text: " " },
    { kind: "member", id: ADA_ID },
  ]);
  assert.equal(mentionToken({ kind: "emoji", id: PARROT_ID }), `<:${PARROT_ID}>`);
  const decoded = decodeMentions(
    body,
    [{ id: ADA_ID, name: "Ada" }],
    () => null,
    undefined,
    [],
    [{ id: PARROT_ID, name: "parrot" }],
  );
  assert.equal(decoded.text, "Hi :parrot: @Ada");
  assert.deepEqual(
    decoded.ranges.map((range) => range.kind),
    ["member"],
  );
  // Without the emoji, the token stays and goes out again unchanged.
  assert.equal(decodeMentions(`<:${PARROT_ID}>`, [], () => null).text, `<:${PARROT_ID}>`);
  // In code it stays what was typed.
  assert.equal(
    decodeMentions(`\`<:${PARROT_ID}>\``, [], () => null, undefined, [], [{ id: PARROT_ID, name: "parrot" }]).text,
    `\`<:${PARROT_ID}>\``,
  );
});

test("in an address, `:` opens no list of emoji: the name would stay text there and the emoji would break the link", () => {
  assert.equal(triggerAt("https://example.com/:ta", 23), null);
  assert.equal(triggerAt("siehe www.example.com?q=:ta", 27), null);
  assert.deepEqual(triggerAt("siehe :ta", 9), { kind: "emoji", query: "ta", start: 6, end: 9 });
});
