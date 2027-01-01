import assert from "node:assert/strict";
import test from "node:test";
import { $insertDataTransferForRichText, $insertGeneratedNodes } from "@lexical/clipboard";
import { $createTableSelection } from "@lexical/table";
import {
  $createNodeSelection,
  $createTextNode,
  $getRoot,
  $getSelection,
  $selectAll,
  $setSelection,
  INSERT_PARAGRAPH_COMMAND,
  KEY_TAB_COMMAND,
  UNDO_COMMAND,
} from "lexical";
import { TABLE_COLUMNS_MAX, TABLE_ROWS_MAX } from "../../src/constants/chat.ts";
import { BOLD, CODE, fingerprint, formulaInLine, ITALIC, normalBlocks } from "../../src/lib/rich-text/document.ts";
import {
  $addTable,
  $formatState,
  $readBlocks,
  $setFormula,
  $setLineSize,
  $writeBlocks,
  createComposerEditor,
  fieldOf,
  loadField,
  toggleBlock,
} from "../../src/lib/rich-text/editor.ts";
import { $createFormulaNode, FormulaNode } from "../../src/lib/rich-text/formula-node.ts";
import { readField } from "../../src/lib/rich-text/read.ts";
import { $changeTable, $createTable, $forCell, TABLE_AS_TEXT_TAG, tableFits } from "../../src/lib/rich-text/table.ts";
import { writeField } from "../../src/lib/rich-text/write.ts";

// Headings, tables and formulas in the rich-text field (specification 3.7), without a browser. What needs one (pasted
// HTML, clicks, the focus) is in tests/e2e/rich-text-structure.spec.ts.

function editorWith(text, formulas = true) {
  const editor = createComposerEditor((error) => {
    throw error;
  }, formulas);
  const source = loadField(editor, text, []);
  edit(editor, () => $getRoot().selectEnd());
  return { editor, text: () => fieldOf(editor, source).text, state: () => editor.read($formatState) };
}

function edit(editor, fn) {
  let result;
  editor.update(
    () => {
      result = fn();
    },
    { discrete: true },
  );
  return result;
}

// Letter by letter, as a person types; a line break is Shift+Enter. What the editor makes of it follows each letter.
async function type(editor, text) {
  for (const char of text) {
    if (char === "\n") {
      editor.dispatchCommand(INSERT_PARAGRAPH_COMMAND, undefined);
    } else {
      edit(editor, () => $getSelection().insertText(char));
    }
    await Promise.resolve();
  }
}

function formulasIn(editor) {
  const all = (node) =>
    node instanceof FormulaNode ? 1 : (node.getChildren?.() ?? []).reduce((n, c) => n + all(c), 0);
  return editor.read(() => all($getRoot()));
}

function tab(editor, shiftKey = false) {
  let prevented = false;
  editor.dispatchCommand(KEY_TAB_COMMAND, { shiftKey, preventDefault: () => (prevented = true) });
  return prevented;
}

const row = (cells) => `| ${cells.join(" | ")} |`;
function table(columns, rows) {
  const cells = Array.from({ length: columns }, (_, column) => `c${column}`);
  return [row(cells), row(cells.map(() => "---")), ...Array.from({ length: rows }, () => row(cells))].join("\n");
}

test("signs typed at the start of a line make a heading, four and more the third size, and none in a cell or a list", async () => {
  for (const [typed, stored, size] of [
    ["# Titel", "# Titel", 1],
    ["## Titel", "## Titel", 2],
    ["### Titel", "### Titel", 3],
    ["##### Titel", "### Titel", 3],
  ]) {
    const { editor, text, state } = editorWith("");
    await type(editor, typed);
    assert.equal(text(), stored);
    assert.equal(state().size, size);
  }
  const channel = editorWith("");
  await type(channel.editor, "#general");
  assert.equal(channel.text(), "#general");
  assert.equal(channel.state().size, 0);
  const cell = editorWith("");
  edit(cell.editor, $addTable);
  await type(cell.editor, "# a");
  assert.equal(cell.text().split("\n")[0], "| # a |  |  |");
  const list = editorWith("- ");
  await type(list.editor, "# a");
  assert.equal(list.text(), "- \\# a");
});

test("a new line after a heading is text, and the size of a line goes and comes with the toolbar", async () => {
  const { editor, text, state } = editorWith("");
  edit(editor, () => $setLineSize(2));
  await type(editor, "Titel\nText");
  assert.equal(text(), "## Titel\nText");
  assert.equal(state().size, 0);
  edit(editor, () => $selectAll());
  edit(editor, () => $setLineSize(1));
  assert.equal(text(), "# Titel\n# Text");
  edit(editor, () => $setLineSize(0));
  assert.equal(text(), "Titel\nText");
  // In a list no line has a size.
  const list = editorWith("- item");
  assert.equal(list.state().size, null);
  edit(list.editor, () => $setLineSize(1));
  assert.equal(list.text(), "- item");
});

test("two dollar signs around it make a formula as the last one is typed; a price stays a price", async () => {
  const { editor, text } = editorWith("");
  await type(editor, "Es gilt $$E = m*c^2*$$ immer");
  assert.equal(text(), "Es gilt $$E = m*c^2*$$ immer");
  assert.equal(formulasIn(editor), 1);
  for (const typed of ["5$ und 10$", "$5, $6", "US$$ 5", "$$$ 5 $$$"]) {
    const price = editorWith("");
    await type(price.editor, typed);
    assert.equal(formulasIn(price.editor), 0, typed);
  }
  // Undone, it is what was typed.
  editor.dispatchCommand(UNDO_COMMAND, undefined);
});

test("a formula on its own lines is made by the closing signs", async () => {
  const { editor, text, state } = editorWith("");
  await type(editor, "vorher\n$$\na = b\nc_1 = d_1\n$$");
  // The caret goes on in a line below.
  assert.equal(text(), "vorher\n$$\na = b\nc_1 = d_1\n$$\n");
  await type(editor, "nachher");
  assert.equal(text(), "vorher\n$$\na = b\nc_1 = d_1\n$$\nnachher");
  assert.equal(state().formula, null);
  // Signs in code or in the text of a link begin none.
  for (const [signs, kept] of [
    ["`$$`", "`$$`\nx\n"],
    ["[$$](https://example.com)", "](https://example.com)\nx\n"],
  ]) {
    const verbatim = editorWith(`${signs}\nx\n`);
    await type(verbatim.editor, "$$");
    assert.equal(formulasIn(verbatim.editor), 0, signs);
    assert.ok(verbatim.text().includes(kept), verbatim.text());
  }
});

test("a table typed with pipes becomes one with the last sign of its delimiter row, or with the line after it", async () => {
  const closed = editorWith("");
  await type(closed.editor, "vorher\n| **a** | b |\n| --- | --: |");
  assert.deepEqual(closed.state().table, {
    row: 1,
    column: 0,
    rows: 1,
    columns: 2,
    align: null,
    moreRows: true,
    moreColumns: true,
  });
  await type(closed.editor, "1");
  assert.equal(tab(closed.editor), true);
  await type(closed.editor, "2");
  assert.equal(closed.text(), "vorher\n\n| **a** | b |\n| --- | --: |\n| 1 | 2 |");

  const open = editorWith("");
  await type(open.editor, "a | b\n--- | ---");
  assert.equal(open.state().table, null);
  await type(open.editor, "\n1");
  assert.equal(open.text(), "| a | b |\n| --- | --- |\n| 1 |  |");

  // As many cells in both lines; otherwise it stays text, which the message shows as such.
  const text = editorWith("");
  await type(text.editor, "| a | b |\n| --- |");
  assert.equal(text.state().table, null);
});

test("Tab and Shift+Tab go from cell to cell and leave the table at its end and its beginning", () => {
  const { editor, state } = editorWith("");
  assert.equal(tab(editor), false, "outside a table, Tab goes on in the page");
  edit(editor, $addTable);
  const visited = [];
  for (let step = 0; step < 9; step += 1) {
    const { row: at, column } = state().table;
    visited.push(`${at}.${column}`);
    assert.equal(tab(editor), true);
  }
  assert.deepEqual(visited, ["0.0", "0.1", "0.2", "1.0", "1.1", "1.2", "2.0", "2.1", "2.2"]);
  assert.equal(state().table, null);
  assert.equal(tab(editor), false);
  // Back from the line below, and out at the beginning into a new line.
  edit(editor, () => $getRoot().getFirstChild().selectStart());
  assert.equal(state().table.row, 0);
  assert.equal(tab(editor, true), true);
  assert.equal(state().table, null);
  assert.equal(
    editor.read(() => $getRoot().getChildrenSize()),
    3,
  );
});

test("a cell holds one line: a new one goes to the cell below, and from the last row out of the table", async () => {
  const { editor, text, state } = editorWith("");
  edit(editor, $addTable);
  await type(editor, "a\nb\nc\nunten");
  assert.equal(state().table, null);
  assert.equal(text(), "| a |  |  |\n| --- | --- | --- |\n| b |  |  |\n| c |  |  |\n\nunten");
});

test("the table's menu adds and removes rows and columns, aligns a column and removes the table", async () => {
  const { editor, text, state } = editorWith("");
  edit(editor, $addTable);
  await type(editor, "a");
  edit(editor, () => $changeTable({ kind: "addRow", before: true }));
  assert.equal(state().table.row, 0);
  assert.equal(state().table.rows, 3);
  await type(editor, "h");
  assert.equal(text().split("\n").slice(0, 3).join("\n"), "| h |  |  |\n| --- | --- | --- |\n| a |  |  |");
  edit(editor, () => $changeTable({ kind: "addColumn", before: false }));
  await type(editor, "n");
  edit(editor, () => $changeTable({ kind: "align", align: "center" }));
  assert.equal(state().table.align, "center");
  assert.equal(text().split("\n").slice(0, 2).join("\n"), "| h | n |  |  |\n| --- | :-: | --- | --- |");
  // A row added later is aligned as its column.
  edit(editor, () => $changeTable({ kind: "addRow", before: false }));
  assert.equal(state().table.align, "center");
  for (const kind of ["removeColumn", "removeColumn", "removeColumn"]) {
    edit(editor, () => $changeTable({ kind }));
  }
  assert.equal(state().table.columns, 1);
  for (let step = 0; step < 4; step += 1) {
    edit(editor, () => $changeTable({ kind: "removeRow" }));
  }
  assert.equal(state().table.rows, 0);
  edit(editor, () => $changeTable({ kind: "remove" }));
  assert.equal(state().table, null);
  assert.equal(text(), "");
});

test("a row above the header takes its alignment over", () => {
  const { editor, text } = editorWith("| a | b |\n| --: | :-: |\n| 1 | 2 |");
  edit(editor, () => $getRoot().getFirstChild().selectStart());
  edit(editor, () => $changeTable({ kind: "addRow", before: true }));
  assert.equal(text(), "|  |  |\n| --: | :-: |\n| a | b |\n| 1 | 2 |");
});

test("a table grows to 20 columns and 100 rows and no further", () => {
  assert.equal(TABLE_COLUMNS_MAX, 20);
  assert.equal(TABLE_ROWS_MAX, 100);
  assert.equal(tableFits(20, 100, 0), true);
  assert.equal(tableFits(21, 1, 0), false);
  assert.equal(tableFits(1, 101, 0), false);
  assert.equal(tableFits(1, 1, 20 * 101 - 1), false);

  const wide = editorWith(table(20, 1));
  edit(wide.editor, () => $getRoot().getFirstChild().selectStart());
  assert.equal(wide.state().table.columns, 20);
  assert.equal(wide.state().table.moreColumns, false);
  edit(wide.editor, () => $changeTable({ kind: "addColumn", before: false }));
  assert.equal(wide.state().table.columns, 20);

  const long = editorWith(table(1, 100));
  edit(long.editor, () => $getRoot().getFirstChild().selectStart());
  assert.equal(long.state().table.moreRows, false);
  edit(long.editor, () => $changeTable({ kind: "addRow", before: false }));
  assert.equal(long.state().table.rows, 100);

  // Larger ones are text, as in the message.
  for (const text of [table(21, 1), table(1, 101)]) {
    const large = editorWith(text);
    assert.equal(
      large.editor.read(() => $getRoot().getFirstChild().getType()),
      "paragraph",
    );
    assert.equal(large.text(), text);
  }
});

test("a table is not made where the text holds as many cells as it can", () => {
  const full = editorWith(table(20, 100));
  assert.equal(edit(full.editor, $addTable), false);
  assert.equal(full.text(), table(20, 100));
});

test("lists, quotes and code stay out of a cell", () => {
  const { editor, text, state } = editorWith("");
  edit(editor, $addTable);
  const before = text();
  for (const kind of ["bullet", "number", "quote", "code"]) {
    toggleBlock(editor, kind, state());
  }
  assert.equal(text(), before);
});

test("a formula is set within the text or on its own line, changed, and removed", async () => {
  const { editor, text } = editorWith("");
  await type(editor, "Es gilt ");
  edit(editor, () => $setFormula({ source: "E = mc^2", display: false }));
  await type(editor, " immer");
  assert.equal(text(), "Es gilt $$E = mc^2$$ immer");
  const select = () =>
    edit(editor, () => {
      const formula = $getRoot()
        .getChildren()
        .flatMap((block) => block.getChildren())
        .find((node) => node instanceof FormulaNode);
      const selection = $createNodeSelection();
      selection.add(formula.getKey());
      $setSelection(selection);
    });
  select();
  edit(editor, () => $setFormula({ source: "a\n= b", display: true }));
  assert.equal(text(), "Es gilt \n$$\na\n= b\n$$\n immer".replaceAll(" \n", "\n").replaceAll("\n ", "\n"));
  select();
  edit(editor, () => $setFormula({ source: "a\n= b", display: false }));
  assert.match(text(), /\$\$a = b\$\$/u);
  select();
  edit(editor, () => $setFormula(null));
  assert.ok(!text().includes("$"), text());
});

test("behind a formula on its own line the text goes on below it", async () => {
  const { editor, text } = editorWith("");
  await type(editor, "Also ");
  edit(editor, () => $setFormula({ source: "x", display: true }));
  // A second one right behind it, then text.
  edit(editor, () => $setFormula({ source: "y", display: true }));
  await type(editor, "nach");
  assert.equal(text(), "Also\n$$\nx\n$$\n$$\ny\n$$\nnach");
  // One within the text that gets a line of its own.
  const moved = editorWith("Es gilt $$x$$");
  edit(moved.editor, () => {
    const selection = $createNodeSelection();
    selection.add($getRoot().getFirstChild().getLastChild().getKey());
    $setSelection(selection);
  });
  edit(moved.editor, () => $setFormula({ source: "x", display: true }));
  await type(moved.editor, "immer");
  assert.equal(moved.text(), "Es gilt\n$$\nx\n$$\nimmer");
});

test("in a cell, a list and a heading a formula stands within the text", () => {
  for (const [stored, expected] of [
    ["- x ", "- x $$a = b$$"],
    ["# x ", "# x $$a = b$$"],
  ]) {
    const { editor, text, state } = editorWith(stored);
    assert.equal(state().ownLines, false);
    edit(editor, () => {
      $getSelection().insertText(" ");
      $setFormula({ source: "a\n= b", display: true });
    });
    assert.equal(text(), expected);
  }
  const cell = editorWith("");
  edit(cell.editor, $addTable);
  assert.equal(cell.state().ownLines, false);
  // A bar in a formula ends no cell, and a double one is written without one.
  edit(cell.editor, () => $setFormula({ source: "|a| = \\|b\\|", display: true }));
  assert.equal(cell.text().split("\n")[0], "| $$\\|a\\| = \\Vert b\\Vert $$ |  |  |");
});

test("dollar signs that are none of a formula's leave the line as typed", async () => {
  for (const [typed, stored] of [
    ["Bei $$ ist **viel** los", "Bei $$ ist **viel** los"],
    ["kostet $$ $$ oder so", "kostet \\$$ \\$$ oder so"],
    ["https://a.example/$$x$$ ", "<https://a.example/$$x$$>"],
    ["5$$, aber **viel**", "5$$, aber **viel**"],
    ["`echo $$` ist *die* **PID**", "`echo $$` ist *die* **PID**"],
    ["(https://a.example/$$x$$)", "(<https://a.example/$$x$$>)"],
  ]) {
    const { editor, text } = editorWith("");
    await type(editor, typed);
    assert.equal(text(), stored);
    assert.equal(
      editor.read(() =>
        $getRoot()
          .getAllTextNodes()
          .some((node) => node.hasFormat("bold")),
      ),
      typed.includes("**"),
    );
    assert.equal(formulasIn(editor), 0);
  }
  const code = editorWith("```\ncurl\n```");
  edit(code.editor, () => $getRoot().getFirstChild().selectEnd());
  await type(code.editor, " https://a.example/$$x$$");
  assert.equal(code.text(), "```\ncurl https://a.example/$$x$$\n```");
});

// Selects the cells from one to another, each by its row and column.
function selectCells(editor, from, to) {
  edit(editor, () => {
    const grid = $getRoot().getFirstChild();
    const [first, last] = [from, to].map(([row, column]) => grid.getChildAtIndex(row).getChildAtIndex(column));
    const selection = $createTableSelection();
    selection.set(grid.getKey(), first.getKey(), last.getKey());
    $setSelection(selection);
  });
}

test("several selected cells take no link and no formula", () => {
  const { editor, state } = editorWith(table(2, 1));
  assert.equal(state().cells, false);
  selectCells(editor, [0, 0], [1, 1]);
  assert.equal(state().cells, true);
});

test("a table pasted into selected cells fills those, and grows nothing", () => {
  const { editor, text } = editorWith(table(20, 1));
  selectCells(editor, [0, 18], [0, 19]);
  edit(editor, () => {
    const pasted = $createTable(
      [],
      [
        ["X", "Y", "Z"],
        ["1", "2", "3"],
      ].map((cells) => cells.map((cell) => [$createTextNode(cell)])),
    );
    const { nodes, refused } = $forCell([pasted]);
    assert.equal(refused, false);
    $insertGeneratedNodes(editor, nodes, $getSelection());
  });
  const [header, , row] = text().split("\n");
  assert.match(header, /\| c17 \| X \| Y \|$/u);
  assert.match(row, /\| c17 \| c18 \| c19 \|$/u);
});

// What a paste of plain text leaves in the field, and whether the field says that a table became text.
function paste(editor, text) {
  let told = false;
  const stop = editor.registerUpdateListener(({ tags }) => {
    told ||= tags.has(TABLE_AS_TEXT_TAG);
  });
  const data = { getData: (type) => (type === "text/plain" ? text : ""), types: ["text/plain"], files: [] };
  edit(editor, () => $insertDataTransferForRichText(data, $getSelection(), editor));
  stop();
  return told;
}

test("a table pasted as Markdown becomes one, and text with a notice where it is larger than a message shows", async () => {
  for (const [columns, rows, fits] of [
    [20, 1, true],
    [21, 1, false],
    [1, 100, true],
    [1, 101, false],
  ]) {
    const { editor, text } = editorWith("");
    assert.equal(paste(editor, table(columns, rows)), !fits, `${columns} columns, ${rows} rows`);
    assert.equal(
      editor.read(() => $getRoot().getFirstChild().getType()),
      fits ? "table" : "paragraph",
    );
    // As text, its delimiter row is escaped: with fewer columns it would be a table.
    assert.equal(text().replace("\\|", "|"), table(columns, rows));
  }
  // In the middle of a line it stands below it.
  const below = editorWith("");
  await type(below.editor, "Zahlen: ");
  paste(below.editor, table(2, 1));
  assert.equal(below.text(), `Zahlen:\n\n${table(2, 1)}`);
});

test("a formula keeps its own signs, with a space behind the dollar signs as well", async () => {
  for (const typed of [
    "$$ 2*3*4 $$",
    "$$ f^*(x) = g^*(y) $$",
    "$$ \\hat{x}_{1} + \\hat{x}_{2} $$",
    "$$ f^{**} = g^{**} $$",
    "$$E[X](t)$$",
  ]) {
    const { editor, text } = editorWith("");
    await type(editor, typed);
    assert.equal(formulasIn(editor), 1, typed);
    assert.equal(text().replace(/\$\$ | \$\$/gu, "$$$$"), typed.replace(/\$\$ | \$\$/gu, "$$$$"));
  }
});

test("dollar signs typed around a formula on its own lines leave it alone", async () => {
  const { editor } = editorWith("");
  await type(editor, "$$\n");
  edit(editor, () => $setFormula({ source: "q^2", display: true }));
  await type(editor, "\n$$");
  assert.equal(
    editor.read(() =>
      $readBlocks()
        .filter((block) => block.type === "formula")
        .map((block) => block.source)
        .join(),
    ),
    "q^2",
  );
});

test("a formula on its own lines pasted into a line stands below it", async () => {
  const { editor, text } = editorWith("");
  await type(editor, "Also ");
  paste(editor, "$$\ny\n$$\nnoch");
  assert.equal(text(), "Also\n$$\ny\n$$\nnoch");
  // Right behind a link too.
  const link = editorWith("[t](https://b.example)");
  paste(link.editor, "$$\ny\n$$");
  assert.equal(link.text(), "[t](https://b.example)\n$$\ny\n$$");
});

test("a table pasted into a cell fills the cells from there on, as far as the table may grow", () => {
  const { editor, text } = editorWith("");
  edit(editor, $addTable);
  tab(editor);
  assert.equal(paste(editor, "| x | y | z |\n| --- | --- | --- |\n| 1 | 2 | 3 |"), false);
  assert.equal(text(), "|  | x | y | z |\n| --- | --- | --- | --- |\n|  | 1 | 2 | 3 |\n|  |  |  |  |");
  // One too large for that is text in the cell.
  const large = editorWith(table(20, 1));
  edit(large.editor, () => $getRoot().getFirstChild().selectEnd());
  assert.equal(paste(large.editor, table(2, 1)), true);
  assert.equal(large.state().table.columns, 20);
});

test("a formula within the text goes on after a line, and a comment in it takes the end of its line along", () => {
  for (const [source, line] of [
    ["a\n  = b", "a = b"],
    ["\\text{hello%\nworld}", "\\text{helloworld}"],
    ["\\alpha% first\n% second\nb", "\\alpha b"],
    ["5\\%\n= x", "5\\% = x"],
    ["\\\\%\nb", "\\\\b"],
  ]) {
    assert.equal(formulaInLine(source), line);
  }
});

test("an address in a cell keeps its pipe as a number, also where it was code", () => {
  const cell = (...runs) => [
    { type: "table", align: [null], rows: [[runs.map(([text, format]) => ({ type: "text", text, format }))]] },
  ];
  for (const blocks of [
    cell(["https://example.com/a\\|b", CODE]),
    cell(["https://example.com/a", 0], ["\\|b", CODE]),
  ]) {
    assert.deepEqual(normalBlocks(blocks), cell(["https://example.com/a\\%7Cb", 0]));
  }
});

test("text pasted into a cell stays in its line, and begins no block there", () => {
  const { editor, text } = editorWith("");
  edit(editor, $addTable);
  paste(editor, "- eins");
  assert.equal(text().split("\n")[0], "| - eins |  |  |");
  paste(editor, "\nzwei\n\n> drei");
  assert.equal(text().split("\n")[0], "| - eins zwei drei |  |  |");
});

// Documents of headings, tables and formulas between lines of text, also in quotes, as the editor may hold them: with
// the signs that end a cell, a formula or a heading in their text.
function documents(seed, count) {
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (items) => items[Math.floor(random() * items.length)];
  const word = () =>
    Array.from({ length: 1 + Math.floor(random() * 5) }, () => pick([..."aab  ||$$##-:*_\\."])).join("");
  const source = () => pick(["x", "x^2 + y_1", "|a|", "\\|b\\|", "a \\\\ b", "\\$5", "a$b", "x*y*z", "\\text{a # b}"]);
  const inline = () =>
    random() < 0.2
      ? { type: "formula", source: source(), format: pick([0, 0, BOLD]) }
      : { type: "text", text: word(), format: pick([0, 0, 0, BOLD, ITALIC, CODE]) };
  const inlines = () => Array.from({ length: Math.floor(random() * 4) }, inline);
  const block = (depth) => {
    const kind = pick(["line", "line", "heading", "table", "formula", depth < 2 ? "quote" : "line"]);
    switch (kind) {
      case "heading":
        return { type: "heading", level: pick([1, 2, 3]), children: inlines() };
      case "table": {
        const columns = 1 + Math.floor(random() * 3);
        const cells = () => Array.from({ length: columns }, inlines);
        return {
          type: "table",
          align: Array.from({ length: columns }, () => pick([null, "left", "center", "right"])),
          rows: Array.from({ length: 1 + Math.floor(random() * 3) }, cells),
        };
      }
      case "formula":
        return { type: "formula", source: pick([source(), "a\n= b", "", "# x\n- y"]) };
      case "quote":
        return {
          type: "quote",
          children: Array.from({ length: 1 + Math.floor(random() * 3) }, () => block(depth + 1)),
        };
      default:
        // A quote of nothing but empty lines is not looked at here.
        return {
          type: "line",
          children: depth === 0 ? inlines() : [{ type: "text", text: "a", format: 0 }, ...inlines()],
        };
    }
  };
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(random() * 4) }, () => block(0)));
}

test("headings, tables and formulas are written as Markdown that reads back as the same, whatever they hold", () => {
  // Without formulas, those of the documents become their source.
  for (const formulas of [true, false]) {
    const { editor } = editorWith("", formulas);
    for (const blocks of documents(7, 600)) {
      edit(editor, () => $writeBlocks(blocks));
      const held = editor.read($readBlocks);
      const written = writeField(held, null, formulas);
      assert.equal(
        fingerprint(readField(written.text, written.ranges, [], formulas).blocks),
        fingerprint(held),
        JSON.stringify(written.text),
      );
    }
    assert.ok(formulas || formulasIn(editor) === 0);
  }
});

test("where the Space has no formulas, two dollar signs stay text as typed, and go out without a backslash", async () => {
  for (const typed of [
    "Also $$E = mc^2$$ und $$a$$",
    "$$\n\\frac{a}{b}\n$$\ndanach",
    "- $$x$$",
    "# $$x$$",
    "$5, $$$ und US$$",
  ]) {
    const { editor, text } = editorWith("", false);
    await type(editor, typed);
    assert.equal(formulasIn(editor), 0, typed);
    assert.equal(text(), typed);
  }
  // What looks like a format between them is one, as the message shows it.
  const { editor, text } = editorWith("", false);
  await type(editor, "$$a **b** c$$");
  assert.equal(editor.read($readBlocks)[0].children[1].format, BOLD);
  assert.equal(text(), "$$a **b** c$$");
});

test("a text with formulas is the same before and after the setting changes", () => {
  const stored =
    "Also $$a_1 * b_2$$ und\n\n$$\n\\frac{a}{b}\n\n> c\n$$\n\n| $$x$$ | b |\n| --- | --- |\n| $$y \\| z$$ | 5$$ |";
  for (const formulas of [true, false]) {
    const { editor, text } = editorWith(stored, formulas);
    assert.equal(formulasIn(editor), formulas ? 4 : 0);
    assert.equal(text(), stored);
  }
  // Changed behind them, they keep their signs: a formula again once the Space has them.
  const { editor, text } = editorWith("So $$a_1 * b_2$$", false);
  edit(editor, () => $getSelection().insertText("!"));
  assert.equal(text(), "So $$a_1 * b_2$$!");
  assert.equal(formulasIn(editorWith(text()).editor), 1);
});

test("a field without formulas does not write what one with them wrote lately", async () => {
  const written = [];
  for (const formulas of [true, false]) {
    const field = editorWith("", formulas);
    await type(field.editor, "a\n$$\nb");
    written.push(field.text());
  }
  assert.deepEqual(written, ["a\n\\$$\nb", "a\n$$\nb"]);
});

test("a formula that comes into a field without them, from a Space that has them, is its source", async () => {
  const pasted = editorWith("", false);
  await type(pasted.editor, "Also ");
  edit(pasted.editor, () =>
    $insertGeneratedNodes(pasted.editor, [$createFormulaNode("E = mc^2", false)], $getSelection()),
  );
  assert.equal(formulasIn(pasted.editor), 0);
  assert.equal(pasted.text(), "Also $$E = mc^2$$");
  const asText = editorWith("", false);
  await type(asText.editor, "Also ");
  paste(asText.editor, "$$x$$ und\n$$\ny\n$$");
  assert.equal(formulasIn(asText.editor), 0);
  assert.equal(asText.text(), "Also $$x$$ und\n$$\ny\n$$");
});
