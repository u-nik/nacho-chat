import {
  $createTableCellNode,
  $createTableNode,
  $createTableRowNode,
  $isTableCellNode,
  $isTableNode,
  $isTableRowNode,
  $isTableSelection,
  TableCellHeaderStates,
  TableCellNode,
  TableNode,
  TableRowNode,
} from "@lexical/table";
import {
  $addUpdateTag,
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isLineBreakNode,
  $isParagraphNode,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_CRITICAL,
  type ElementNode,
  INSERT_LINE_BREAK_COMMAND,
  INSERT_PARAGRAPH_COMMAND,
  KEY_TAB_COMMAND,
  type LexicalEditor,
  type LexicalNode,
  mergeRegister,
  type ParagraphNode,
} from "lexical";
import { TABLE_CELLS_MAX, TABLE_COLUMNS_MAX, TABLE_ROWS_MAX } from "../../constants/chat.ts";
import { DELIMITER_ROW } from "./document.ts";
import { $ancestor, $isBlockHolder } from "./tree.ts";
import type { ColumnAlignment, TableChange, TableState } from "./view.ts";

// Tables in the rich-text field (specification 3.7): the nodes of @lexical/table, held to what a message can have. The
// first row is the header, every cell holds one line of text, a column is aligned as a whole, and no table is larger
// than a message shows.

// Marks an update in which a table became text because it is too large.
export const TABLE_AS_TEXT_TAG = "nacho-table-as-text";

// What the button inserts: a header, and rows of empty cells below it.
const NEW_COLUMNS = 3;
const NEW_ROWS = 2;

// Between the cells of a table that became text.
const CELL_GAP = " | ";

// Whether a table can stand in the text, given its rows without the header and the cells of the other tables.
export function tableFits(columns: number, rows: number, others: number): boolean {
  return columns <= TABLE_COLUMNS_MAX && rows <= TABLE_ROWS_MAX && others + columns * (rows + 1) <= TABLE_CELLS_MAX;
}

function $rowsOf(table: TableNode): TableRowNode[] {
  return table.getChildren().filter($isTableRowNode);
}

function $cellsOf(row: TableRowNode | undefined): TableCellNode[] {
  return row?.getChildren().filter($isTableCellNode) ?? [];
}

function $sizeOf(table: TableNode): { columns: number; rows: number } {
  const rows = $rowsOf(table);
  return { columns: Math.max(0, ...rows.map((row) => row.getChildrenSize())), rows: rows.length - 1 };
}

// The cells of all tables of the text but this one.
function $cellsBeside(table: TableNode | null): number {
  const count = (node: LexicalNode): number => {
    if ($isTableNode(node)) {
      const { columns, rows } = $sizeOf(node);
      return node.is(table) ? 0 : columns * (rows + 1);
    }
    return $isElementNode(node) && $isBlockHolder(node)
      ? node.getChildren().reduce((sum, child) => sum + count(child), 0)
      : 0;
  };
  return count($getRoot());
}

export function $createTable(
  align: readonly ColumnAlignment[],
  rows: readonly (readonly LexicalNode[])[][],
): TableNode {
  return $createTableNode().append(
    ...rows.map((cells, row) =>
      $createTableRowNode().append(
        ...cells.map((content, column) =>
          $createTableCellNode(row === 0 ? TableCellHeaderStates.ROW : TableCellHeaderStates.NO_STATUS)
            .append($createParagraphNode().append(...content))
            .setFormat(align[column] ?? ""),
        ),
      ),
    ),
  );
}

function alignmentOf(cell: TableCellNode | undefined): ColumnAlignment {
  const format = cell?.getFormatType();
  return format === "left" || format === "center" || format === "right" ? format : null;
}

// The table's cells, each with what it holds, and how its columns are aligned.
export function $tableContent(table: TableNode): { align: ColumnAlignment[]; rows: LexicalNode[][][] } {
  const rows = $rowsOf(table).map($cellsOf);
  return {
    align: (rows[0] ?? []).map(alignmentOf),
    rows: rows.map((cells) => cells.map((cell) => cell.getChildren())),
  };
}

// What is pasted into a cell: one table alone goes into the cells from there on, as far as the table may grow, or into
// the selected ones, and any other becomes lines of text. `refused`: a table was too large for that.
export function $forCell(nodes: LexicalNode[]): { nodes: LexicalNode[]; refused: boolean } {
  const place = $place();
  const [only, ...more] = nodes;
  if (place === null || !nodes.some($isTableNode)) {
    return { nodes, refused: false };
  }
  if ($isTableNode(only) && more.length === 0) {
    if ($isTableSelection($getSelection())) {
      return { nodes, refused: false };
    }
    const [own, pasted] = [$sizeOf(place.table), $sizeOf(only)];
    const columns = Math.max(own.columns, place.column + pasted.columns);
    if (tableFits(columns, Math.max(own.rows, place.row + pasted.rows), $cellsBeside(place.table))) {
      return { nodes, refused: false };
    }
  }
  return {
    nodes: nodes.flatMap((node) => ($isTableNode(node) ? $linesOf(node) : [node])),
    refused: $isTableNode(only) && more.length === 0,
  };
}

// --- Holding a table to what a message can have ------------------------------------------------------------------

// What a cell was given (blocks, lines) as one line of text.
function $settleLine(cell: TableCellNode): void {
  const [first, ...more] = cell.getChildren();
  if ($isParagraphNode(first) && more.length === 0 && !first.getChildren().some($isLineBreakNode)) {
    return;
  }
  const line = $isParagraphNode(first) ? first : $createParagraphNode();
  const content: LexicalNode[] = [];
  let apart = false;
  const collect = (node: LexicalNode): void => {
    if ($isLineBreakNode(node)) {
      apart = true;
    } else if ($isElementNode(node) && !node.isInline()) {
      apart = true;
      node.getChildren().forEach(collect);
      apart = true;
    } else {
      if (apart && content.length > 0) {
        content.push($createTextNode(" "));
      }
      apart = false;
      content.push(node);
    }
  };
  const blocks = cell.getChildren();
  blocks.forEach(collect);
  if (line.getParent() === null) {
    cell.append(line);
  }
  for (const child of line.getChildren().filter($isLineBreakNode)) {
    child.remove();
  }
  line.append(...content);
  for (const block of blocks) {
    if (!block.is(line)) {
      block.remove();
    }
  }
}

function $settleHeader(cell: TableCellNode, header: boolean): void {
  const state = header ? TableCellHeaderStates.ROW : TableCellHeaderStates.NO_STATUS;
  if (cell.getHeaderStyles() !== state) {
    cell.setHeaderStyles(state);
  }
}

function $settleCell(cell: TableCellNode): void {
  const row = cell.getParent();
  const table = row?.getParent();
  if (!$isTableRowNode(row) || !$isTableNode(table)) {
    return;
  }
  const header = $rowsOf(table)[0];
  $settleHeader(cell, row.is(header));
  const align = alignmentOf($cellsOf(header)[cell.getIndexWithinParent()]) ?? "";
  if (cell.getFormatType() !== align) {
    cell.setFormat(align);
  }
  if (cell.getWidth() !== undefined) {
    cell.setWidth(undefined);
  }
  if (cell.getVerticalAlign() !== undefined) {
    cell.setVerticalAlign(undefined);
  }
  $settleLine(cell);
}

// A table as lines of text, one per row.
function $linesOf(table: TableNode): ParagraphNode[] {
  return $rowsOf(table).map((row) =>
    $createParagraphNode().append(
      ...$cellsOf(row).flatMap((cell, column) => {
        $settleLine(cell);
        const content = cell.getChildren().flatMap((line) => ($isElementNode(line) ? line.getChildren() : []));
        return column === 0 ? content : [$createTextNode(CELL_GAP), ...content];
      }),
    ),
  );
}

function $becomeLines(table: TableNode): void {
  const held = $ancestor($getSelection()?.getNodes()[0] ?? table, $isTableNode)?.is(table) === true;
  const lines = $linesOf(table);
  for (const line of lines) {
    table.insertBefore(line);
  }
  if (held) {
    lines[lines.length - 1]?.selectEnd();
  }
  table.remove();
}

function $settleTable(table: TableNode): void {
  if (!$isBlockHolder(table.getParent())) {
    // In a cell, it becomes text with the rest (`$settleLine`).
    return;
  }
  const { columns, rows } = $sizeOf(table);
  if (!tableFits(columns, rows, $cellsBeside(table))) {
    $becomeLines(table);
    $addUpdateTag(TABLE_AS_TEXT_TAG);
    return;
  }
  // A row that came or went at the top changes what the header is.
  $rowsOf(table)
    .slice(0, 2)
    .forEach((row, index) => {
      for (const cell of $cellsOf(row)) {
        $settleHeader(cell, index === 0);
      }
    });
  if (table.getColWidths() !== undefined) {
    table.setColWidths(undefined);
  }
  if (table.getFormatType() !== "") {
    table.setFormat("");
  }
  if (table.getStyle() !== "") {
    table.setStyle("");
  }
  // Below a table there is always a line to go on in, for whoever has no arrow keys either.
  if (table.getNextSibling() === null) {
    table.insertAfter($createParagraphNode());
  }
}

// --- In a table --------------------------------------------------------------------------------------------------

interface Place {
  table: TableNode;
  cell: TableCellNode;
  row: number;
  column: number;
}

function $placeOf(node: LexicalNode): Place | null {
  const cell = $ancestor(node, $isTableCellNode);
  const row = cell?.getParent();
  const table = row?.getParent();
  if (cell === null || !$isTableRowNode(row) || !$isTableNode(table)) {
    return null;
  }
  return { table, cell, row: row.getIndexWithinParent(), column: cell.getIndexWithinParent() };
}

// The cell the caret is in, or the last one selected.
function $place(): Place | null {
  const selection = $getSelection();
  return $isRangeSelection(selection) || $isTableSelection(selection) ? $placeOf(selection.focus.getNode()) : null;
}

export function $isInCell(node: LexicalNode): boolean {
  return $ancestor(node, $isTableCellNode) !== null;
}

export function $tableState(): TableState | null {
  const place = $place();
  if (place === null) {
    return null;
  }
  const { table, cell, row, column } = place;
  const { rows, columns } = $sizeOf(table);
  const others = $cellsBeside(table);
  return {
    row,
    column,
    rows,
    columns,
    align: alignmentOf(cell),
    moreRows: tableFits(columns, rows + 1, others),
    moreColumns: tableFits(columns + 1, rows, others),
  };
}

function $goToCell(table: TableNode, row: number, column: number): void {
  const rows = $rowsOf(table);
  const cells = $cellsOf(rows[Math.min(Math.max(row, 0), rows.length - 1)]);
  cells[Math.min(Math.max(column, 0), cells.length - 1)]?.selectEnd();
}

// Out of the table, to what follows it or stands before it: a new line where there is nothing.
function $leave(table: TableNode, back: boolean): void {
  const beside = back ? table.getPreviousSibling() : table.getNextSibling();
  if ($isElementNode(beside)) {
    if (back) {
      beside.selectEnd();
    } else {
      beside.selectStart();
    }
    return;
  }
  const line = $createParagraphNode();
  if (back) {
    table.insertBefore(line);
  } else {
    table.insertAfter(line);
  }
  line.select();
}

// To the next cell or the one before, row by row, and out of the table at its end or beginning; false: the caret is in
// no table.
function $stepCell(back: boolean): boolean {
  const place = $place();
  if (place === null) {
    return false;
  }
  const cells = $rowsOf(place.table).flatMap($cellsOf);
  const next = cells[cells.findIndex((cell) => cell.is(place.cell)) + (back ? -1 : 1)];
  if (next === undefined) {
    $leave(place.table, back);
  } else {
    next.selectEnd();
  }
  return true;
}

// A cell has one line: a new one goes to the cell below, and out of the table from its last row.
function $stepRow(): boolean {
  const place = $place();
  if (place === null) {
    return false;
  }
  if (place.row >= $sizeOf(place.table).rows) {
    $leave(place.table, false);
  } else {
    $goToCell(place.table, place.row + 1, place.column);
  }
  return true;
}

function $newRow(table: TableNode): TableRowNode {
  return $createTableRowNode().append(
    // Above the others it is the header, which says how the columns are aligned.
    ...$cellsOf($rowsOf(table)[0]).map((cell) =>
      $createTableCellNode().append($createParagraphNode()).setFormat(cell.getFormatType()),
    ),
  );
}

export function $changeTable(change: TableChange): void {
  const place = $place();
  const state = $tableState();
  if (place === null || state === null) {
    return;
  }
  const { table, row, column } = place;
  const rows = $rowsOf(table);
  switch (change.kind) {
    case "addRow": {
      if (state.moreRows) {
        const added = $newRow(table);
        if (change.before) {
          rows[row]?.insertBefore(added);
        } else {
          rows[row]?.insertAfter(added);
        }
        $goToCell(table, change.before ? row : row + 1, column);
      }
      return;
    }
    case "addColumn": {
      if (state.moreColumns) {
        for (const cells of rows.map($cellsOf)) {
          const added = $createTableCellNode().append($createParagraphNode());
          if (change.before) {
            cells[column]?.insertBefore(added);
          } else {
            cells[column]?.insertAfter(added);
          }
        }
        $goToCell(table, row, change.before ? column : column + 1);
      }
      return;
    }
    case "align":
      for (const cells of rows.map($cellsOf)) {
        cells[column]?.setFormat(change.align ?? "");
      }
      return;
    case "removeRow":
      if (state.rows > 0) {
        $goToCell(table, row === state.rows ? row - 1 : row + 1, column);
        rows[row]?.remove();
        return;
      }
      break;
    case "removeColumn":
      if (state.columns > 1) {
        $goToCell(table, row, column === state.columns - 1 ? column - 1 : column + 1);
        for (const cells of rows.map($cellsOf)) {
          cells[column]?.remove();
        }
        return;
      }
      break;
    case "remove":
      break;
  }
  // Without a row or a column, nothing is left of it.
  $leave(table, false);
  table.remove();
}

// Puts a new table in place of an empty line, or below the block the caret is in, and goes into its first cell; false:
// the text holds as many cells as it can.
export function $insertTable(block: ElementNode): boolean {
  if (!tableFits(NEW_COLUMNS, NEW_ROWS, $cellsBeside(null))) {
    return false;
  }
  const columns = Array.from({ length: NEW_COLUMNS }, () => []);
  const table = $createTable(
    [],
    Array.from({ length: NEW_ROWS + 1 }, () => columns),
  );
  if ($isParagraphNode(block) && block.isEmpty()) {
    block.replace(table);
  } else {
    block.insertAfter(table);
  }
  $goToCell(table, 0, 0);
  return true;
}

// --- A table typed as Markdown -----------------------------------------------------------------------------------

// How the columns are aligned that a line under the header names (`--- | :-:`); null: no such line.
function alignments(line: string): ColumnAlignment[] | null {
  if (!DELIMITER_ROW.test(line)) {
    return null;
  }
  const cells = line
    .trim()
    .replace(/^\||\|$/gu, "")
    .split("|");
  return cells.map((cell) => {
    const side = cell.trim();
    const [left, right] = [side.startsWith(":"), side.endsWith(":")];
    return left && right ? "center" : right ? "right" : left ? "left" : null;
  });
}

// Text between two pipes, before it becomes a node of its own.
interface CellText {
  text: string;
  format: number;
}

// A line of text as the cells its pipes make of it, with their formats, names and links. A pipe in code or behind a
// backslash is text.
function $cellsOfLine(line: ParagraphNode): (LexicalNode | CellText)[][] {
  const cells: (LexicalNode | CellText)[][] = [[]];
  for (const child of line.getChildren()) {
    if (!$isTextNode(child) || child.isToken() || child.hasFormat("code") || !child.getTextContent().includes("|")) {
      cells[cells.length - 1]?.push(child);
      continue;
    }
    child
      .getTextContent()
      .split(/(?<!\\)\|/u)
      .forEach((part, index) => {
        if (index > 0) {
          cells.push([]);
        }
        if (part !== "") {
          cells[cells.length - 1]?.push({ text: part.replaceAll("\\|", "|"), format: child.getFormat() });
        }
      });
  }
  const isBlank = (cell: (LexicalNode | CellText)[] | undefined) =>
    cell?.every((part) => ("text" in part ? part.text : part.getTextContent()).trim() === "");
  const text = line.getTextContent().trim();
  // The pipes at both ends of the line belong to no cell.
  const start = text.startsWith("|") && isBlank(cells[0]) ? 1 : 0;
  const end = cells.length - (text.endsWith("|") && cells.length > start + 1 && isBlank(cells.at(-1)) ? 1 : 0);
  return cells.slice(start, end);
}

// The header and the line under it that the caret ends, where they make a table.
function $typedTable(): { header: ParagraphNode; delimiter: ParagraphNode; align: ColumnAlignment[] } | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) {
    return null;
  }
  const delimiter = $ancestor(selection.anchor.getNode(), $isParagraphNode);
  const header = delimiter?.getPreviousSibling();
  if (delimiter === null || !$isParagraphNode(header) || !$isBlockHolder(delimiter.getParent())) {
    return null;
  }
  const [only, ...more] = delimiter.getChildren();
  const atEnd = selection.anchor.key === only?.getKey() && selection.anchor.offset === only.getTextContentSize();
  const align = more.length === 0 && atEnd ? alignments(delimiter.getTextContent()) : null;
  if (align === null || header.getTextContent().trim() === "" || $cellsOfLine(header).length !== align.length) {
    return null;
  }
  return tableFits(align.length, 1, $cellsBeside(null)) ? { header, delimiter, align } : null;
}

// Makes a table of the two lines, with an empty row to go on in; false: the caret does not end such lines.
export function $makeTypedTable(): boolean {
  const typed = $typedTable();
  if (typed === null) {
    return false;
  }
  const { header, delimiter, align } = typed;
  const cells = $cellsOfLine(header).map((cell) =>
    cell.map((part) => ("text" in part ? $createTextNode(part.text).setFormat(part.format) : part)),
  );
  const table = $createTable(align, [cells, align.map(() => [])]);
  header.insertBefore(table);
  header.remove();
  delimiter.remove();
  $goToCell(table, 1, 0);
  $settleTable(table);
  return true;
}

// Whether what was just typed ends the line under the header: its last pipe. Without one, the next line does.
export function $endsTypedTable(): boolean {
  return $typedTable()?.delimiter.getTextContent().endsWith("|") === true;
}

// --- Registering -------------------------------------------------------------------------------------------------

// The table right beside a caret that stands between the blocks, where the arrow keys leave it at the edge of the text.
function $tableAtCaret(): { table: TableNode; before: boolean } | null {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) {
    return null;
  }
  const holder = selection.anchor.getNode();
  if (!$isElementNode(holder) || !$isBlockHolder(holder)) {
    return null;
  }
  const next = holder.getChildAtIndex(selection.anchor.offset);
  const previous = holder.getChildAtIndex(selection.anchor.offset - 1);
  if (selection.anchor.offset === 0 && $isTableNode(next)) {
    return { table: next, before: true };
  }
  return next === null && $isTableNode(previous) ? { table: previous, before: false } : null;
}

export function registerTables(editor: LexicalEditor): () => void {
  return mergeRegister(
    editor.registerNodeTransform(TableCellNode, $settleCell),
    editor.registerNodeTransform(TableNode, $settleTable),
    editor.registerNodeTransform(TableRowNode, (row) => {
      if (row.getHeight() !== undefined) {
        row.setHeight(undefined);
      }
    }),
    editor.registerUpdateListener(() => {
      if (editor.read($tableAtCaret) !== null) {
        editor.update(() => {
          const at = $tableAtCaret();
          if (at !== null) {
            $leave(at.table, at.before);
          }
        });
      }
    }),
    editor.registerCommand(
      KEY_TAB_COMMAND,
      (event) => {
        if (!$stepCell(event.shiftKey)) {
          return false;
        }
        event.preventDefault();
        return true;
      },
      COMMAND_PRIORITY_CRITICAL,
    ),
    editor.registerCommand(INSERT_PARAGRAPH_COMMAND, () => $stepRow() || $makeTypedTable(), COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(INSERT_LINE_BREAK_COMMAND, $stepRow, COMMAND_PRIORITY_CRITICAL),
  );
}
