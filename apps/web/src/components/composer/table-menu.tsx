import type { ReactNode } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ColumnAlignment, TableChange, TableState } from "@/lib/rich-text/view";
import { useMessages } from "@/messages";

// A column that says nothing stands at the left, as in the message.
const ALIGNMENTS = ["left", "center", "right"] as const satisfies readonly ColumnAlignment[];

interface TableMenuProps {
  table: TableState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (change: TableChange) => void;
  // The menu is closed: work continues in the field.
  onClosed: () => void;
  // The button that opens it.
  children: ReactNode;
}

// What the toolbar's button for tables offers in a table (specification 3.7): for the row and the column the caret is
// in, and for the table.
export function TableMenu({ table, open, onOpenChange, onChange, onClosed, children }: TableMenuProps) {
  const texts = useMessages().composer.format;
  const added = [
    { id: "row-above", name: texts.rowAbove, change: { kind: "addRow", before: true }, possible: table.moreRows },
    { id: "row-below", name: texts.rowBelow, change: { kind: "addRow", before: false }, possible: table.moreRows },
    {
      id: "column-left",
      name: texts.columnLeft,
      change: { kind: "addColumn", before: true },
      possible: table.moreColumns,
    },
    {
      id: "column-right",
      name: texts.columnRight,
      change: { kind: "addColumn", before: false },
      possible: table.moreColumns,
    },
  ] as const satisfies readonly { id: string; name: string; change: TableChange; possible: boolean }[];
  const names = { left: texts.alignLeft, center: texts.alignCenter, right: texts.alignRight };
  const alignment = table.align ?? "left";
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
        data-testid="format-table-menu"
      >
        {added.map(({ id, name, change, possible }) => (
          <DropdownMenuItem
            key={id}
            disabled={!possible}
            onSelect={() => onChange(change)}
            data-testid={`format-table-${id}`}
          >
            {name}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{texts.align}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={alignment}
          onValueChange={(value) => {
            const next = ALIGNMENTS.find((entry) => entry === value);
            if (next !== undefined && next !== alignment) {
              onChange({ kind: "align", align: next === "left" ? null : next });
            }
          }}
          aria-label={texts.align}
        >
          {ALIGNMENTS.map((entry) => (
            <DropdownMenuRadioItem key={entry} value={entry} data-testid={`format-table-align-${entry}`}>
              {names[entry]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        {/* Without its last row or column, there would be no table left. */}
        <DropdownMenuItem
          disabled={table.rows === 0}
          onSelect={() => onChange({ kind: "removeRow" })}
          data-testid="format-table-remove-row"
        >
          {texts.removeRow}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={table.columns === 1}
          onSelect={() => onChange({ kind: "removeColumn" })}
          data-testid="format-table-remove-column"
        >
          {texts.removeColumn}
        </DropdownMenuItem>
        <DropdownMenuItem
          variant="danger"
          onSelect={() => onChange({ kind: "remove" })}
          data-testid="format-table-remove"
        >
          {texts.removeTable}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
