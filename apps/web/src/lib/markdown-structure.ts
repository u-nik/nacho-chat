import { headingAtx } from "micromark-core-commonmark";
import { gfmTable } from "micromark-extension-gfm-table";
import { math } from "micromark-extension-math";
import { TABLE_CELLS_MAX, TABLE_COLUMNS_MAX, TABLE_ROWS_MAX } from "../constants/chat.ts";

// Headings, tables and, where the Space has them, formulas of a message (specification 3.7), each a little stricter
// than the syntax it comes from. markdown-syntax.ts puts them together with the rest of the subset.

type Construct = typeof headingAtx;
type State = Parameters<Construct["tokenize"]>[1];
// A line ending is below -2, a tab and what it stands for -2 and -1, the end of the text or of its quote or list null.
type Code = Parameters<State>[0];

const DOLLAR = 36;
const endsLine = (code: Code): boolean => code === null || code < -2;

// The construct, read only where what follows up to `stop` fits. The parser puts looking ahead back itself.
function onlyWhere(
  construct: Construct,
  stop: (code: Code) => boolean,
  fits: (read: string, end: Code) => boolean,
): Construct {
  const ahead: Construct = {
    partial: true,
    tokenize(effects, ok, nok) {
      let read = "";
      const look: State = (code) => {
        if (code !== null && !stop(code)) {
          effects.consume(code);
          read += code < 0 ? " " : String.fromCharCode(code);
          return look;
        }
        effects.exit("data");
        return fits(read, code) ? ok(code) : nok(code);
      };
      return (code) => {
        effects.enter("data");
        return look(code);
      };
    },
  };
  return {
    ...construct,
    tokenize(effects, ok, nok) {
      return effects.check(ahead, construct.tokenize.call(this, effects, ok, nok), nok);
    },
  };
}

// `# ` and a text. Signs alone stay what was typed: an empty heading would show nothing. The name is its own: the
// construct it comes from is turned off by name.
const heading: Construct = {
  ...onlyWhere(headingAtx, endsLine, (line) => /^#{1,6} [# ]*[^# ]/u.test(line)),
  name: "limitedHeading",
};

// A formula stands between two dollar signs on each side, no more and no fewer: `$$$` is a price. On lines of its own,
// nothing else stands on the line that begins it, and another line follows; the one that ends it may have more signs, as
// with code.
const { flow, text } = math({ singleDollarTextMath: false });
const formulaBlock = onlyWhere(
  constructOf(flow?.[DOLLAR]),
  endsLine,
  (line, end) => end !== null && /^\$\$ *$/u.test(line),
);
const formulaInText = onlyWhere(
  constructOf(text?.[DOLLAR]),
  (code) => code !== DOLLAR,
  (signs) => signs === "$$",
);

const table = constructOf(gfmTable().flow?.null);

function constructOf(entry: Construct | Construct[] | undefined): Construct {
  const [construct] = [entry ?? []].flat();
  if (construct === undefined) {
    throw new Error("the parser's extension does not have the expected construct");
  }
  return construct;
}

// What the parser says while it makes the tree (mdast-util-from-markdown), as far as formulas need it.
interface TreeContext {
  data: { inTable?: boolean | undefined };
  config: Record<"enter" | "exit", { data: (this: TreeContext, token: unknown) => void }>;
  stack: { value?: string }[];
  enter: (node: object, token: unknown) => void;
  exit: (token: unknown) => void;
  buffer: () => void;
  resume: () => string;
}
type TreeStep = (this: TreeContext, token: unknown) => void;

const enterFormula = (type: "inlineMath" | "math"): TreeStep =>
  function (token) {
    this.enter({ type, value: "", position: undefined }, token);
    this.buffer();
  };

const exitFormula = (read: (this: TreeContext, value: string) => string): TreeStep =>
  function (token) {
    const value = read.call(this, this.resume());
    const formula = this.stack.at(-1);
    if (formula !== undefined) {
      formula.value = value;
    }
    this.exit(token);
  };

const formulaData: TreeStep = function (token) {
  this.config.enter.data.call(this, token);
  this.config.exit.data.call(this, token);
};

// A formula in the tree: its LaTeX as the node's value, like code.
const formulaNodes: Record<"enter" | "exit", Record<string, TreeStep>> = {
  enter: { mathFlow: enterFormula("math"), mathText: enterFormula("inlineMath") },
  exit: {
    // The line endings after the first and before the last line belong to the notation.
    mathFlow: exitFormula((value) => value.replace(/^\n|\n$/gu, "")),
    mathFlowValue: formulaData,
    // In a table, a pipe is written `\|`, in a formula as in code.
    mathText: exitFormula(function (value) {
      return this.data.inTable === true ? value.replaceAll("\\|", "|") : value;
    }),
    mathTextData: formulaData,
  },
};

interface TableNode {
  type: string;
  align?: readonly unknown[];
  position?: { start: { line: number }; end: { line: number } } | undefined;
  children?: TableNode[];
  // Of the whole text: whether a table in it is text because it is too large.
  data?: { tableRefused?: boolean } | undefined;
}

// The tables that a message shows as text: larger than allowed, or behind so many others that the cells of all of them
// are too many. The rendering fills every row up to the width of the header, so that a short text can become thousands
// of cells.
function refusedTables(root: TableNode): TableNode[] {
  const refused: TableNode[] = [];
  let cells = 0;
  // Without recursion: the text determines how deep the tree goes.
  const open = [root];
  for (let node = open.pop(); node !== undefined; node = open.pop()) {
    if (node.type !== "table") {
      open.push(...(node.children ?? []).toReversed());
      continue;
    }
    const columns = node.align?.length ?? 0;
    const rows = node.children?.length ?? 0;
    // The header is no row of the table's.
    const fits = columns <= TABLE_COLUMNS_MAX && rows - 1 <= TABLE_ROWS_MAX;
    if (fits && cells + columns * rows <= TABLE_CELLS_MAX) {
      cells += columns * rows;
    } else {
      refused.push(node);
    }
  }
  return refused;
}

// How often a text is read again because of its tables. Text in place of a table can only change what stands next to
// it, so once is enough for nearly every text; what is still too large after that is read without tables.
const READINGS_MAX = 3;

interface Processor {
  data: () => object;
  parser?: unknown;
}

interface SyntaxSettings {
  micromarkExtensions?: unknown[];
  fromMarkdownExtensions?: unknown[];
}

// remark plugin: headings, tables and formulas; without `formulas`, dollar signs are text.
export function structureSyntax(this: Processor, { formulas }: { formulas: boolean }): void {
  // The lines in which no table begins, and whether there are tables at all.
  let refusedLines = new Set<number>();
  let tables = true;
  const settings: SyntaxSettings = this.data();
  settings.micromarkExtensions ??= [];
  settings.micromarkExtensions.push({
    flow: {
      35: heading,
      ...(formulas && { [DOLLAR]: formulaBlock }),
      null: {
        ...table,
        name: "limitedTable",
        tokenize(effects, ok, nok) {
          return tables && !refusedLines.has(this.now().line) ? table.tokenize.call(this, effects, ok, nok) : nok;
        },
      } satisfies Construct,
    },
    text: formulas ? { [DOLLAR]: formulaInText } : {},
  });
  settings.fromMarkdownExtensions ??= [];
  settings.fromMarkdownExtensions.push(formulaNodes);

  const parse = this.parser as (text: string, file: unknown) => TableNode;
  this.parser = (text: string, file: unknown): TableNode => {
    refusedLines = new Set();
    tables = true;
    let root = parse(text, file);
    for (let readings = 1; tables; readings += 1) {
      const refused = refusedTables(root);
      if (refused.length === 0) {
        break;
      }
      tables = readings < READINGS_MAX;
      for (const { position } of refused) {
        for (let line = position?.start.line ?? 0; line <= (position?.end.line ?? 0); line += 1) {
          refusedLines.add(line);
        }
      }
      root = parse(text, file);
      root.data = { ...root.data, tableRefused: true };
    }
    return root;
  };
}
