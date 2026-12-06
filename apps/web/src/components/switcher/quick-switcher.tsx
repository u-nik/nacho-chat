import { useHotkey } from "@tanstack/react-hotkeys";
import { useState } from "react";
import { Avatar } from "@/components/account/avatar";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { Area } from "@/components/layout/area";
import { ErrorNote } from "@/components/layout/error-note";
import { SpaceIcon } from "@/components/space/space-icon";
import { Badge } from "@/components/ui/badge";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HOTKEYS } from "@/constants/hotkeys";
import { grantComposerFocus } from "@/lib/composer-focus";
import { unreadBadge } from "@/lib/conversations";
import { type SwitcherGroups, type SwitcherItem, switcherKey } from "@/lib/switcher";
import { useMessages } from "@/messages";
import { useSwitcher } from "./use-switcher";

const GROUPS = ["conversations", "people", "channels", "spaces"] as const satisfies readonly (keyof SwitcherGroups)[];

function SwitcherEntry({ item }: { item: SwitcherItem }) {
  const texts = useMessages().switcher;
  switch (item.kind) {
    case "conversation":
      return (
        <>
          <ConversationIcon kind={item.conversationKind} />
          <span className="truncate">{item.name}</span>
          {/* Eine stumme Konversation meldet nur ihre Erwähnungen; die tragen wie in der Seitenleiste ihr Zeichen. */}
          {item.unread > 0 && item.mentionsOnly && (
            <Badge variant="warning" className="ml-auto" aria-label={texts.mentions(item.unread)}>
              @{unreadBadge(item.unread)}
            </Badge>
          )}
          {item.unread > 0 && !item.mentionsOnly && (
            <Badge variant="accent" className="ml-auto" aria-label={texts.unread(item.unread)}>
              {unreadBadge(item.unread)}
            </Badge>
          )}
        </>
      );
    case "channel":
      return (
        <>
          <ConversationIcon kind="public" />
          <span className="truncate">{item.name}</span>
        </>
      );
    case "member":
      return (
        <>
          <Avatar name={item.name} src={item.avatarUrl} size="sm" />
          <span className="truncate">{item.name}</span>
        </>
      );
    case "space":
      return (
        <>
          <SpaceIcon name={item.name} icon={item.icon} src={item.iconUrl} size="sm" />
          <span className="truncate">{item.name}</span>
        </>
      );
  }
}

// Steht im Dialog, weil dessen Tastenkürzel nur dort gelten: Dasselbe Kürzel, das ihn geöffnet hat, schließt ihn wieder.
function SwitcherContent({ onDone }: { onDone: () => void }) {
  const texts = useMessages().switcher;
  const [query, setQuery] = useState("");
  const { groups, pick, busy, searching, error } = useSwitcher(query, onDone);
  useHotkey(HOTKEYS["switcher.open"], onDone);
  return (
    // Was passt, entscheidet `switcherGroups` (und für Personen und Channels der Server), nicht die Liste.
    <Command shouldFilter={false} label={texts.title}>
      <CommandInput
        value={query}
        onValueChange={setQuery}
        placeholder={texts.placeholder}
        readOnly={busy}
        data-testid="switcher-input"
      />
      <CommandList label={texts.results} aria-busy={busy || searching} data-testid="switcher-list">
        {/* Eine gescheiterte Suche ist kein leeres Ergebnis: Was aus dem Cache dasteht, ist dann nicht alles. */}
        {error != null && (
          <div className="p-1">
            <ErrorNote error={error} testId="switcher-search-error" />
          </div>
        )}
        {error == null && (
          <CommandEmpty data-testid="switcher-empty" data-searching={searching}>
            {searching ? texts.searching : texts.empty}
          </CommandEmpty>
        )}
        {GROUPS.map(
          (group) =>
            groups[group].length > 0 && (
              <CommandGroup key={group} heading={texts.groups[group]}>
                {groups[group].map((item) => (
                  <CommandItem
                    key={switcherKey(item)}
                    value={switcherKey(item)}
                    disabled={busy}
                    onSelect={() => pick(item)}
                    data-testid="switcher-item"
                    data-kind={item.kind}
                    data-id={item.id}
                    data-name={item.name}
                  >
                    <SwitcherEntry item={item} />
                  </CommandItem>
                ))}
              </CommandGroup>
            ),
        )}
      </CommandList>
    </Command>
  );
}

interface QuickSwitcherProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

// Der Schnellwechsler: tippen, wählen, dort sein. Er zeigt die eigenen Konversationen des Space, mit einer Eingabe auch Personen und weitere Channels, und die anderen Spaces.
export function QuickSwitcher({ open, onOpenChange }: QuickSwitcherProps) {
  const texts = useMessages().switcher;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        closeLabel={null}
        className="top-24 max-w-lg translate-y-0 gap-0 p-0"
        // Solange der Dialog offen war, hielt er den Fokus fest: Jetzt bekommt ihn das Eingabefeld, zu dem gewechselt wurde.
        onCloseAutoFocus={(event) => {
          if (grantComposerFocus()) {
            event.preventDefault();
          }
        }}
        data-testid="quick-switcher"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{texts.title}</DialogTitle>
          <DialogDescription>{texts.description}</DialogDescription>
        </DialogHeader>
        <Area
          fallback={(error) => (
            <div className="p-4">
              <ErrorNote error={error} testId="switcher-error" />
            </div>
          )}
        >
          <SwitcherContent onDone={() => onOpenChange(false)} />
        </Area>
      </DialogContent>
    </Dialog>
  );
}
