import { TABLE_COLUMNS_MAX, TABLE_ROWS_MAX } from "../../constants/chat.ts";

// What other programs and the history put on the clipboard as HTML, before the editor makes its nodes of it.

function rowsOf(table: HTMLTableElement): HTMLTableCellElement[][] {
  return [...table.rows].map((row) => [...row.cells]);
}

function columnsOf(rows: readonly HTMLTableCellElement[][]): number {
  return rows.reduce(
    (most, cells) =>
      Math.max(
        most,
        cells.reduce((sum, cell) => sum + cell.colSpan, 0),
      ),
    0,
  );
}

// A table that only places what it holds: one cell, or tables in it.
function isLayout(table: HTMLTableElement, rows: readonly HTMLTableCellElement[][]): boolean {
  return rows.flat().length <= 1 || table.querySelector("table") !== null;
}

function lineOf(dom: Document, cells: readonly HTMLTableCellElement[]): HTMLElement {
  const line = dom.createElement("p");
  line.textContent = cells.map((cell) => (cell.textContent ?? "").replace(/\s+/gu, " ").trim()).join(" | ");
  return line;
}

// Where the styles of an element wait until it is read.
const STYLE = "data-pasted-style";

// The HTML with its styles set aside: the page's Content Security Policy refuses them here too (specification 5.12), and
// WebKit would report each as a violation. The rules of a `<style>` become those of a script, which never runs in what a
// parser returns.
function withoutStyles(html: string): string {
  return html
    .replace(/<(\/?)style\b/giu, "<$1script")
    .replace(/<[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>/giu, (tag) =>
      tag.replace(/"[^"]*"|'[^']*'|\sstyle(?=\s*=)/giu, (part) => (/^\s/u.test(part) ? ` ${STYLE}` : part)),
    );
}

// The styles again, as a script may set them: some programs write bold and italic text, code and what is not bold only
// this way, and the editor reads them there.
function giveStylesBack(dom: Document): void {
  for (const element of dom.querySelectorAll<HTMLElement>(`[${STYLE}]`)) {
    element.style.cssText = element.getAttribute(STYLE) ?? "";
    element.removeAttribute(STYLE);
  }
}

// Reads the HTML and makes text of every table that is larger than a message shows, before a node is made for each of
// its cells (`refused`: there was one). A heading of a message is as large as it was there, not as the level it has for
// screen readers.
export function readPastedHtml(html: string): { dom: Document; refused: boolean } {
  const dom = new DOMParser().parseFromString(withoutStyles(html), "text/html");
  giveStylesBack(dom);
  let refused = false;
  for (const table of dom.querySelectorAll("table")) {
    const rows = rowsOf(table);
    if (isLayout(table, rows)) {
      const content = rows.flat().map((cell) => {
        const block = dom.createElement("div");
        block.append(...cell.childNodes);
        return block;
      });
      table.replaceWith(...content);
    } else if (rows.length - 1 > TABLE_ROWS_MAX || columnsOf(rows) > TABLE_COLUMNS_MAX) {
      table.replaceWith(...rows.map((cells) => lineOf(dom, cells)));
      refused = true;
    } else {
      rows.forEach((cells, row) => {
        for (const cell of cells) {
          cell.rowSpan = Math.min(cell.rowSpan, rows.length - row);
        }
      });
    }
  }
  for (const heading of dom.querySelectorAll<HTMLElement>("[data-size]")) {
    const size = heading.dataset.size ?? "";
    if (/^[123]$/u.test(size) && /^H\d$/u.test(heading.tagName)) {
      const sized = dom.createElement(`h${size}`);
      sized.append(...heading.childNodes);
      heading.replaceWith(sized);
    }
  }
  return { dom, refused };
}
