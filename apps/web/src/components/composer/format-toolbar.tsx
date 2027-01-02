import { type Hotkey, useAppHotkeys, useHotkeys } from "@tanstack/react-hotkeys";
import {
  Bold,
  Code,
  Heading,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link,
  List,
  ListOrdered,
  type LucideIcon,
  Sigma,
  SquareCode,
  Strikethrough,
  Table,
  TextQuote,
} from "lucide-react";
import {
  type ComponentProps,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { FormField } from "@/components/form/form-field";
import { useHotkeyFormat } from "@/components/hotkeys/use-hotkey-label";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { HOTKEYS, type HotkeyId } from "@/constants/hotkeys";
import { safeLinkTarget, withScheme } from "@/lib/markdown";
import {
  type BlockKind,
  type Format,
  type FormatState,
  type FormulaState,
  LINE_SIZES,
  type LineSize,
  type TableChange,
  type TableState,
} from "@/lib/rich-text/view";
import { textAt } from "@/lib/texts";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { FormulaForm } from "./formula-form";
import { LineSizeMenu } from "./line-size-menu";
import { TableMenu } from "./table-menu";
import type { RichField } from "./use-rich-field";

type Action =
  | { id: HotkeyId; icon: LucideIcon; kind: "format"; format: Format }
  | { id: HotkeyId; icon: LucideIcon; kind: "block"; block: BlockKind }
  | { id: HotkeyId; icon: LucideIcon; kind: "link" | "table" | "formula" }
  | { id: "format.size"; icon: LucideIcon; kind: "size" };

// The sizes of a line in the menu, each with its shortcut and what the button shows for it.
const SIZES = {
  0: { id: "format.text", icon: Heading },
  1: { id: "format.heading1", icon: Heading1 },
  2: { id: "format.heading2", icon: Heading2 },
  3: { id: "format.heading3", icon: Heading3 },
} as const satisfies Record<LineSize, { id: HotkeyId; icon: LucideIcon }>;

// The buttons in their order, each with its shortcut from the central list.
const ACTIONS: readonly Action[] = [
  { id: "format.size", icon: Heading, kind: "size" },
  { id: "format.bold", icon: Bold, kind: "format", format: "bold" },
  { id: "format.italic", icon: Italic, kind: "format", format: "italic" },
  { id: "format.strikethrough", icon: Strikethrough, kind: "format", format: "strikethrough" },
  { id: "format.code", icon: Code, kind: "format", format: "code" },
  { id: "format.link", icon: Link, kind: "link" },
  { id: "format.bulletList", icon: List, kind: "block", block: "bullet" },
  { id: "format.numberedList", icon: ListOrdered, kind: "block", block: "number" },
  { id: "format.quote", icon: TextQuote, kind: "block", block: "quote" },
  { id: "format.codeBlock", icon: SquareCode, kind: "block", block: "code" },
  { id: "format.table", icon: Table, kind: "table" },
  { id: "format.formula", icon: Sigma, kind: "formula" },
];

const WITHOUT_FORMULA = ACTIONS.filter((action) => action.kind !== "formula");

// In a code block the text is code as it stands: no format, no link and no formula there, which the message would not
// show. A cell of a table holds one line, several of them have no one place for a link or a formula, and a selected
// formula is no text.
function available(action: Action, state: FormatState): boolean {
  switch (action.kind) {
    case "formula":
      return !state.codeBlock && !state.cells;
    case "size":
      return state.size !== null;
    case "table":
      return state.formula === null;
    case "block":
      return state.formula === null && state.table === null;
    case "format":
      return state.formula === null && !state.codeBlock;
    case "link":
      return state.formula === null && !state.codeBlock && !state.cells;
  }
}

function pressed(action: Action, state: FormatState): boolean {
  switch (action.kind) {
    case "format":
      return state.formats[action.format];
    case "link":
      return state.link !== null;
    case "size":
      return state.size !== null && state.size !== 0;
    case "table":
      return state.table !== null;
    case "formula":
      return state.formula !== null;
    case "block":
      switch (action.block) {
        case "bullet":
          return state.list === "bullet";
        case "number":
          return state.list === "number";
        case "quote":
          return state.quote;
        case "code":
          return state.codeBlock;
      }
  }
}

// What the button of an action opens where the caret is.
function menuOf(action: Action, state: FormatState): "menu" | "dialog" | undefined {
  switch (action.kind) {
    case "size":
      return "menu";
    case "table":
      return state.table === null ? undefined : "menu";
    case "formula":
      return "dialog";
    default:
      return undefined;
  }
}

interface FormatToolbarProps {
  field: RichField;
  locked: boolean;
  // At the end of the row: the switch to the text field.
  end?: ReactNode;
  // Out of sight, its shortcuts keep working; those that open something next to its button need the toolbar and ask for
  // it.
  shown?: boolean;
  onNeeded?: () => void;
  testId: string;
}

// The toolbar of the rich-text field (specification 3.7): one tab stop, the arrow keys move between its buttons. Each
// button shows whether its format applies at the caret, and says when it turns a format on or off. The shortcuts of the
// central list work while the field has focus.
export function FormatToolbar({ field, locked, end, shown = true, onNeeded, testId }: FormatToolbarProps) {
  const messages = useMessages();
  const texts = messages.composer.format;
  const names = messages.hotkeys.names;
  const hotkeys = useAppHotkeys();
  const format = useHotkeyFormat();
  const { controller, view, root, openFormula: formulaAsked } = field;
  const actions = field.hasFormulas ? ACTIONS : WITHOUT_FORMULA;
  const [chosen, setActive] = useState(0);
  const active = Math.min(chosen, actions.length - 1);
  const [announced, setAnnounced] = useState<{ id: number; text: string } | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [address, setAddress] = useState("");
  // After the first attempt to apply it, the address's error follows what is typed.
  const [linkChecked, setLinkChecked] = useState(false);
  const [tableOpen, setTableOpen] = useState(false);
  // The dialog for a formula, with what it begins with; `changes`: the formula is in the text already.
  const [formula, setFormula] = useState<{ initial: FormulaState; changes: boolean } | null>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  // Another editor, as when the Space switches formulas on or off, has no place for what was opened in the one before.
  const [seen, setSeen] = useState(controller);
  if (controller !== seen) {
    setSeen(controller);
    setLinkOpen(false);
    setTableOpen(false);
    setFormula(null);
  }

  const say = (text: string) => setAnnounced((current) => ({ id: (current?.id ?? 0) + 1, text }));
  const announce = (name: string, on: boolean) => say(on ? texts.on({ name }) : texts.off({ name }));

  const openLink = () => {
    if (controller === null || locked) {
      return;
    }
    onNeeded?.();
    controller.keepSelection();
    setAddress(view.formats.link ?? "");
    setLinkChecked(false);
    setLinkOpen(true);
  };

  const openFormula = (changed: FormulaState | null) => {
    if (controller === null || locked) {
      return;
    }
    onNeeded?.();
    controller.keepSelection();
    setFormula({
      initial: changed ?? { source: controller.selectedText().trim(), display: false },
      changes: changed !== null,
    });
  };
  const changeFormula = useEffectEvent((changed: FormulaState) => openFormula(changed));
  useLayoutEffect(() => {
    formulaAsked.current = (changed) => changeFormula(changed);
    return () => {
      formulaAsked.current = null;
    };
  }, [formulaAsked]);

  const applyFormula = (next: FormulaState | null) => {
    if (controller === null) {
      return;
    }
    controller.formula(next);
    setFormula(null);
    say(next === null ? texts.formulaGone : texts.formulaSet);
  };

  const sayTable = (table: TableState | null) =>
    say(table === null ? texts.tableGone : texts.tableNow({ columns: table.columns, rows: table.rows }));

  // In a table, the button and its shortcut open the menu for it.
  const runTable = () => {
    if (controller === null) {
      return;
    }
    if (view.formats.table !== null) {
      onNeeded?.();
      setTableOpen(true);
      return;
    }
    const { table } = controller.addTable();
    controller.focus();
    if (table === null) {
      toast.info(texts.tableFull, { testId: "toast-table-full" });
    } else {
      sayTable(table);
    }
  };

  const changeTable = (change: TableChange) => {
    if (controller !== null && !locked) {
      sayTable(controller.changeTable(change).table);
    }
  };

  const setSize = (size: LineSize) => {
    if (controller === null || locked || view.formats.size === null) {
      return;
    }
    controller.setLineSize(size);
    announce(textAt(names, SIZES[size].id), true);
  };

  const run = (action: Action) => {
    if (controller === null || locked || !available(action, view.formats)) {
      return;
    }
    switch (action.kind) {
      case "size":
        // Its button opens the menu by itself.
        return;
      case "link":
        openLink();
        return;
      case "table":
        runTable();
        return;
      case "formula":
        openFormula(view.formats.formula);
        return;
      case "format":
      case "block":
        break;
    }
    const name = textAt(names, action.id);
    const after =
      action.kind === "format" ? controller.toggleFormat(action.format) : controller.toggleBlock(action.block);
    announce(name, pressed(action, after));
    controller.focus();
  };

  const applyLink = (url: string | null) => {
    if (controller === null) {
      return;
    }
    const after = controller.link(url);
    setLinkOpen(false);
    announce(names.format.link, after.link !== null);
  };

  useHotkeys(
    [
      ...actions.flatMap((action) =>
        action.kind === "size" ? [] : [{ hotkey: HOTKEYS[action.id], callback: () => run(action) }],
      ),
      ...LINE_SIZES.map((size) => ({ hotkey: HOTKEYS[SIZES[size].id], callback: () => setSize(size) })),
    ],
    { target: root, enabled: controller !== null && !locked },
  );

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    // React also passes on the keys of the menus and dialogs that its buttons open.
    if (event.target instanceof Node && !event.currentTarget.contains(event.target)) {
      return;
    }
    const last = actions.length - 1;
    const next =
      event.key === "ArrowRight"
        ? active === last
          ? 0
          : active + 1
        : event.key === "ArrowLeft"
          ? active === 0
            ? last
            : active - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) {
      return;
    }
    event.preventDefault();
    setActive(next);
    buttons.current[next]?.focus();
  };

  const keysOf = (id: HotkeyId): string | null => {
    const bound: Hotkey | null = hotkeys[id].hotkey;
    return bound === null ? null : format(bound);
  };
  const nameOf = (action: Action): string => {
    if (action.kind === "size") {
      return texts.size({ name: textAt(names, SIZES[view.formats.size ?? 0].id) });
    }
    return action.kind === "table" && view.formats.table !== null ? texts.tableOptions : textAt(names, action.id);
  };
  const titleOf = (action: Action): string => {
    const keys = action.kind === "size" ? null : keysOf(action.id);
    return keys === null ? nameOf(action) : `${nameOf(action)} (${keys})`;
  };

  // What an action's button opens stands around it, or next to it.
  const opening = (action: Action, button: ReactNode): ReactNode => {
    const { size, table } = view.formats;
    const goOn = () => controller?.focus();
    if (action.kind === "size" && size !== null) {
      return (
        <LineSizeMenu
          size={size}
          name={(entry) => textAt(names, SIZES[entry].id)}
          keys={(entry) => keysOf(SIZES[entry].id)}
          onChoose={setSize}
          onClosed={goOn}
        >
          {button}
        </LineSizeMenu>
      );
    }
    if (action.kind === "table" && table !== null) {
      return (
        <TableMenu table={table} open={tableOpen} onOpenChange={setTableOpen} onChange={changeTable} onClosed={goOn}>
          {button}
        </TableMenu>
      );
    }
    if (action.kind === "formula") {
      return (
        <Popover open={formula !== null} onOpenChange={(open) => !open && setFormula(null)}>
          <PopoverAnchor asChild>{button}</PopoverAnchor>
          <PopoverContent
            align="start"
            side="top"
            className="max-h-(--radix-popover-content-available-height) w-80 max-w-(--radix-popover-content-available-width) overflow-y-auto"
            aria-label={names.format.formula}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              goOn();
            }}
            data-testid="format-formula-dialog"
          >
            {formula !== null && (
              <FormulaForm
                initial={formula.initial}
                ownLines={view.formats.ownLines}
                onApply={applyFormula}
                onRemove={formula.changes ? () => applyFormula(null) : null}
              />
            )}
          </PopoverContent>
        </Popover>
      );
    }
    return action.kind === "link" ? <PopoverAnchor asChild>{button}</PopoverAnchor> : button;
  };

  return (
    <>
      {/* In a narrow window the buttons wrap: nothing scrolls sideways (specification 3.16). */}
      <div className={cn("flex items-start gap-1 border-b border-border pb-1", !shown && "hidden")}>
        <Popover
          open={linkOpen}
          onOpenChange={(open) => {
            if (!open) {
              setLinkOpen(false);
            }
          }}
        >
          <div
            role="toolbar"
            aria-label={texts.toolbar}
            aria-orientation="horizontal"
            className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5"
            onKeyDown={move}
            data-testid={testId}
          >
            {actions.map((action, index) => {
              const Icon = action.kind === "size" ? SIZES[view.formats.size ?? 0].icon : action.icon;
              const on = pressed(action, view.formats);
              // A button that opens something says that, and not that it is pressed.
              const state: ComponentProps<"button"> =
                action.kind === "size" || action.kind === "table" || action.kind === "formula"
                  ? { "aria-haspopup": menuOf(action, view.formats) }
                  : { "aria-pressed": on };
              const button = (
                <Button
                  ref={(element) => {
                    buttons.current[index] = element;
                  }}
                  variant="ghost"
                  size="icon"
                  tabIndex={index === active ? 0 : -1}
                  aria-label={nameOf(action)}
                  {...state}
                  title={titleOf(action)}
                  disabled={controller === null || locked}
                  // Focusable all the same, so that the toolbar keeps its stop for Tab.
                  aria-disabled={available(action, view.formats) ? undefined : true}
                  className="border border-transparent data-[on=true]:border-control data-[on=true]:bg-surface-raised"
                  // A click keeps focus and the selection in the field.
                  onMouseDown={(event) => event.preventDefault()}
                  onFocus={() => setActive(index)}
                  onClick={() => run(action)}
                  data-testid="format-button"
                  data-format={action.id}
                  data-on={on}
                >
                  <Icon aria-hidden="true" />
                </Button>
              );
              return <Fragment key={action.id}>{opening(action, button)}</Fragment>;
            })}
          </div>
          <PopoverContent
            align="start"
            side="top"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              controller?.focus();
            }}
            data-testid="format-link-dialog"
          >
            <form
              className="flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                // React passes a submit on through the portal: the composer's form around the toolbar would send.
                event.stopPropagation();
                const url = safeLinkTarget(withScheme(address));
                setLinkChecked(true);
                if (url !== null) {
                  applyLink(url);
                }
              }}
            >
              <FormField
                label={texts.linkLabel}
                error={linkChecked && safeLinkTarget(withScheme(address)) === null ? texts.linkInvalid : null}
                testId="format-link"
              >
                {(control) => (
                  <Input
                    {...control}
                    value={address}
                    inputMode="url"
                    autoComplete="url"
                    placeholder={texts.linkPlaceholder}
                    onChange={(event) => setAddress(event.target.value)}
                    data-testid="format-link-input"
                  />
                )}
              </FormField>
              <div className="flex justify-end gap-2">
                {view.formats.link !== null && (
                  <Button variant="outline" size="sm" onClick={() => applyLink(null)} data-testid="format-link-remove">
                    {texts.linkRemove}
                  </Button>
                )}
                <Button type="submit" size="sm" data-testid="format-link-apply">
                  {texts.linkApply}
                </Button>
              </div>
            </form>
          </PopoverContent>
        </Popover>
        {end}
      </div>
      <div aria-live="polite" className="sr-only" data-testid="format-announcer">
        {announced !== null && <p key={announced.id}>{announced.text}</p>}
      </div>
    </>
  );
}
