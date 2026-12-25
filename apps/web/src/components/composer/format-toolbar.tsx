import { type Hotkey, useAppHotkeys, useHotkeys } from "@tanstack/react-hotkeys";
import {
  Bold,
  Code,
  Italic,
  Link,
  List,
  ListOrdered,
  type LucideIcon,
  SquareCode,
  Strikethrough,
  TextQuote,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import { FormField } from "@/components/form/form-field";
import { useHotkeyFormat } from "@/components/hotkeys/use-hotkey-label";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { HOTKEYS, type HotkeyId } from "@/constants/hotkeys";
import { safeLinkTarget } from "@/lib/markdown";
import type { BlockKind, Format, FormatState } from "@/lib/rich-text/view";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { RichField } from "./use-rich-field";

type Action =
  | { id: HotkeyId; icon: LucideIcon; kind: "format"; format: Format }
  | { id: HotkeyId; icon: LucideIcon; kind: "block"; block: BlockKind }
  | { id: HotkeyId; icon: LucideIcon; kind: "link" };

// The buttons in their order, each with its shortcut from the central list.
const ACTIONS: readonly Action[] = [
  { id: "format.bold", icon: Bold, kind: "format", format: "bold" },
  { id: "format.italic", icon: Italic, kind: "format", format: "italic" },
  { id: "format.strikethrough", icon: Strikethrough, kind: "format", format: "strikethrough" },
  { id: "format.code", icon: Code, kind: "format", format: "code" },
  { id: "format.link", icon: Link, kind: "link" },
  { id: "format.bulletList", icon: List, kind: "block", block: "bullet" },
  { id: "format.numberedList", icon: ListOrdered, kind: "block", block: "number" },
  { id: "format.quote", icon: TextQuote, kind: "block", block: "quote" },
  { id: "format.codeBlock", icon: SquareCode, kind: "block", block: "code" },
];

// In a code block the text is code as it stands: no format and no link there, which the message would not show.
function available(action: Action, state: FormatState): boolean {
  return action.kind === "block" || !state.codeBlock;
}

function pressed(action: Action, state: FormatState): boolean {
  switch (action.kind) {
    case "format":
      return state.formats[action.format];
    case "link":
      return state.link !== null;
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

// What a person types as the address: without a scheme it is a web address.
function linkAddress(typed: string): string | null {
  const trimmed = typed.trim();
  if (trimmed === "") {
    return null;
  }
  // After a host, a colon before digits is a port (`example.com:8080`, `localhost:3000`), not a scheme (`tel:030…`).
  const port = /^([a-z0-9-]+\.[a-z0-9.-]+|localhost):\d/i.test(trimmed);
  return safeLinkTarget(/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !port ? trimmed : `https://${trimmed}`);
}

interface FormatToolbarProps {
  field: RichField;
  locked: boolean;
  // At the end of the row: the switch to the text field.
  end?: ReactNode;
  // Out of sight, its shortcuts keep working; the one for a link needs the toolbar and asks for it.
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
  const { controller, view, root } = field;
  const [active, setActive] = useState(0);
  const [announced, setAnnounced] = useState<{ id: number; text: string } | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [address, setAddress] = useState("");
  // After the first attempt to apply it, the address's error follows what is typed.
  const [linkChecked, setLinkChecked] = useState(false);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  const announce = (name: string, on: boolean) =>
    setAnnounced((current) => ({ id: (current?.id ?? 0) + 1, text: on ? texts.on(name) : texts.off(name) }));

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

  const run = (action: Action) => {
    if (controller === null || locked || !available(action, view.formats)) {
      return;
    }
    const name = names[action.id];
    if (action.kind === "link") {
      openLink();
      return;
    }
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
    announce(names["format.link"], after.link !== null);
  };

  useHotkeys(
    ACTIONS.map((action) => ({ hotkey: HOTKEYS[action.id], callback: () => run(action) })),
    { target: root, enabled: controller !== null && !locked },
  );

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = ACTIONS.length - 1;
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

  const label = (action: Action) => {
    const bound: Hotkey | null = hotkeys[action.id].hotkey;
    return bound === null ? names[action.id] : `${names[action.id]} (${format(bound)})`;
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
            {ACTIONS.map((action, index) => {
              const Icon = action.icon;
              const on = pressed(action, view.formats);
              const button = (
                <Button
                  key={action.id}
                  ref={(element) => {
                    buttons.current[index] = element;
                  }}
                  variant="ghost"
                  size="icon"
                  tabIndex={index === active ? 0 : -1}
                  aria-label={names[action.id]}
                  aria-pressed={on}
                  title={label(action)}
                  disabled={controller === null || locked}
                  // Focusable all the same, so that the toolbar keeps its stop for Tab.
                  aria-disabled={available(action, view.formats) ? undefined : true}
                  className="border border-transparent aria-pressed:border-control aria-pressed:bg-surface-raised"
                  // A click keeps focus and the selection in the field.
                  onMouseDown={(event) => event.preventDefault()}
                  onFocus={() => setActive(index)}
                  onClick={() => run(action)}
                  data-testid="format-button"
                  data-format={action.id}
                >
                  <Icon aria-hidden="true" />
                </Button>
              );
              return action.kind === "link" ? (
                <PopoverAnchor asChild key={action.id}>
                  {button}
                </PopoverAnchor>
              ) : (
                button
              );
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
                const url = linkAddress(address);
                setLinkChecked(true);
                if (url !== null) {
                  applyLink(url);
                }
              }}
            >
              <FormField
                label={texts.linkLabel}
                error={linkChecked && linkAddress(address) === null ? texts.linkInvalid : null}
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
