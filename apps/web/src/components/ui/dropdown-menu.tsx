import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { type ComponentProps, createContext, type ReactNode, useContext, useId, useState } from "react";
import { useWideLayout } from "@/components/layout/use-wide-layout";
import { cn } from "@/lib/utils";
import { HotkeyScope } from "./hotkey-scope";

// 8 px to the sides, in every menu (DESIGN.md, Spacing and sizes).
const ITEM =
  "relative flex min-h-9 cursor-default pointer-coarse:min-h-touch items-center gap-2 rounded-control px-2 text-label select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-surface-raised [&_svg]:size-4 [&_svg]:shrink-0";

export function DropdownMenu(props: ComponentProps<typeof DropdownMenuPrimitive.Root>) {
  return <DropdownMenuPrimitive.Root data-slot="dropdown-menu" {...props} />;
}

export function DropdownMenuTrigger(props: ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  return <DropdownMenuPrimitive.Trigger data-slot="dropdown-menu-trigger" {...props} />;
}

// An open menu holds back the page's keyboard shortcuts: otherwise Mod+K would open the quick switcher on top of it,
// and the menu would stay open afterwards.
export function DropdownMenuContent({
  className,
  sideOffset = 4,
  children,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        data-slot="dropdown-menu-content"
        sideOffset={sideOffset}
        className={cn(
          // It opens from its trigger and closes at once (DESIGN.md, Focus and motion).
          "z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-48 origin-(--radix-dropdown-menu-content-transform-origin) overflow-y-auto rounded-surface border border-border bg-surface p-1 text-foreground shadow-raised data-[state=open]:animate-open",
          className,
        )}
        {...props}
      >
        <HotkeyScope>{children}</HotkeyScope>
      </DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  );
}

export function DropdownMenuGroup(props: ComponentProps<typeof DropdownMenuPrimitive.Group>) {
  return <DropdownMenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />;
}

interface DropdownMenuItemProps extends ComponentProps<typeof DropdownMenuPrimitive.Item> {
  variant?: "default" | "danger";
}

export function DropdownMenuItem({ className, variant = "default", ...props }: DropdownMenuItemProps) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      className={cn(ITEM, variant === "danger" && "text-danger data-[highlighted]:bg-danger/10", className)}
      {...props}
    />
  );
}

export function DropdownMenuRadioGroup(props: ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
  return <DropdownMenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />;
}

export function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) {
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn(ITEM, "pl-8", className)}
      {...props}
    >
      {/* The check mark leads, in a slot of 16 px that stays empty while the entry is not the chosen one. */}
      <span className="pointer-events-none absolute left-2 flex size-4 items-center justify-center">
        <DropdownMenuPrimitive.ItemIndicator>
          <Check aria-hidden="true" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.RadioItem>
  );
}

// A choice of its own that is on or off, with the box of a checkbox (`Checkbox`) in the slot of the check mark.
export function DropdownMenuCheckboxItem({
  className,
  children,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={cn(ITEM, "group/checkbox pl-8", className)}
      {...props}
    >
      <span className="pointer-events-none absolute left-1.5 flex size-5 items-center justify-center rounded-control border border-control bg-surface text-accent-foreground group-data-[state=checked]/checkbox:border-accent group-data-[state=checked]/checkbox:bg-accent">
        <DropdownMenuPrimitive.ItemIndicator>
          <Check aria-hidden="true" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  );
}

export function DropdownMenuLabel({ className, ...props }: ComponentProps<typeof DropdownMenuPrimitive.Label>) {
  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      className={cn("px-2 py-2 text-caption text-muted", className)}
      {...props}
    />
  );
}

export function DropdownMenuSeparator({ className, ...props }: ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

// Whether the inner menu is unfolded in the narrow layout; null in the wide one, where Radix keeps that.
interface UnfoldingState {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // The entry names what it unfolds.
  triggerId: string;
  contentId: string;
}
const Unfolding = createContext<UnfoldingState | null>(null);

// A menu within the menu, for a choice among several targets ("Move to group"): it opens beside its entry, by pointer,
// by tap and with the arrow key, and like the menu without animation when it closes. In the narrow layout there is no
// room beside it: a tap unfolds it below its entry, in the same menu, and another one folds it up.
export function DropdownMenuSub({ children }: { children: ReactNode }) {
  const wide = useWideLayout();
  const [open, onOpenChange] = useState(false);
  const triggerId = useId();
  const contentId = useId();
  if (!wide) {
    return <Unfolding value={{ open, onOpenChange, triggerId, contentId }}>{children}</Unfolding>;
  }
  return <DropdownMenuPrimitive.Sub data-slot="dropdown-menu-sub">{children}</DropdownMenuPrimitive.Sub>;
}

export function DropdownMenuSubTrigger({
  className,
  children,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.SubTrigger>) {
  const unfolding = useContext(Unfolding);
  if (unfolding !== null) {
    const Chevron = unfolding.open ? ChevronDown : ChevronRight;
    return (
      <DropdownMenuItem
        className={className}
        {...props}
        id={unfolding.triggerId}
        aria-expanded={unfolding.open}
        aria-controls={unfolding.open ? unfolding.contentId : undefined}
        onSelect={(event) => {
          // The menu stays open.
          event.preventDefault();
          unfolding.onOpenChange(!unfolding.open);
        }}
      >
        {children}
        <Chevron aria-hidden="true" className="ml-auto" />
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      className={cn(ITEM, "data-[state=open]:bg-surface-raised", className)}
      {...props}
    >
      {children}
      <ChevronRight aria-hidden="true" className="ml-auto" />
    </DropdownMenuPrimitive.SubTrigger>
  );
}

// In a low window the menu scrolls: what unfolds comes into view.
function scrollToUnfolded(element: HTMLDivElement | null) {
  element?.scrollIntoView({ block: "nearest" });
}

export function DropdownMenuSubContent({
  className,
  children,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  const unfolding = useContext(Unfolding);
  if (unfolding !== null) {
    return unfolding.open ? (
      // Its entries begin where the text of the entry above does.
      <DropdownMenuGroup
        ref={scrollToUnfolded}
        className={cn("pl-6", className)}
        {...props}
        id={unfolding.contentId}
        aria-labelledby={unfolding.triggerId}
      >
        {children}
      </DropdownMenuGroup>
    ) : null;
  }
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.SubContent
        data-slot="dropdown-menu-sub-content"
        className={cn(
          "z-50 max-h-(--radix-dropdown-menu-content-available-height) min-w-48 origin-(--radix-dropdown-menu-content-transform-origin) overflow-y-auto rounded-surface border border-border bg-surface p-1 text-foreground shadow-raised data-[state=open]:animate-open",
          className,
        )}
        {...props}
      >
        {children}
      </DropdownMenuPrimitive.SubContent>
    </DropdownMenuPrimitive.Portal>
  );
}
