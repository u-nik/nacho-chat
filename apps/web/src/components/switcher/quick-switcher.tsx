import { useHotkey } from "@tanstack/react-hotkeys";
import { useState } from "react";
import { Avatar } from "@/components/account/avatar";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { Area } from "@/components/layout/area";
import { ErrorNote } from "@/components/layout/error-note";
import { BotBadge } from "@/components/members/bot-badge";
import { ExternalMark } from "@/components/members/external-mark";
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
          <BotBadge kind={item.bot ? "bot" : "person"} />
          {/* A muted conversation reports only its mentions; as in the sidebar, those carry their sign. */}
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
          <Avatar id={item.id} name={item.name} src={item.avatarUrl} size="sm" />
          <span className="truncate">{item.name}</span>
          <BotBadge kind={item.bot ? "bot" : "person"} />
          <ExternalMark space={item.externalSpace} />
        </>
      );
    case "space":
      return (
        <>
          <SpaceIcon id={item.id} name={item.name} icon={item.icon} src={item.iconUrl} size="sm" />
          <span className="truncate">{item.name}</span>
        </>
      );
  }
}

// Placed inside the dialog because its keyboard shortcuts apply only there: the same shortcut that opened it closes it
// again.
function SwitcherContent({ onDone }: { onDone: () => void }) {
  const texts = useMessages().switcher;
  const [query, setQuery] = useState("");
  const { groups, pick, busy, searching, error } = useSwitcher(query, onDone);
  useHotkey(HOTKEYS["switcher.open"], onDone);
  return (
    // `switcherGroups` (and, for people and channels, the server) decides what matches, not the list.
    <Command shouldFilter={false} label={texts.title}>
      <CommandInput
        value={query}
        onValueChange={setQuery}
        placeholder={texts.placeholder}
        readOnly={busy}
        data-testid="switcher-input"
      />
      <CommandList label={texts.results} aria-busy={busy || searching} data-testid="switcher-list">
        {/* A failed search is not an empty result: whatever is shown from the cache is then not everything. */}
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

// The quick switcher: type, choose, be there. It shows the person's conversations in the Space, once something is typed
// also people and further channels, and the other Spaces.
export function QuickSwitcher({ open, onOpenChange }: QuickSwitcherProps) {
  const texts = useMessages().switcher;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        closeLabel={null}
        className="top-24 max-w-lg translate-y-0 gap-0 p-0"
        // While the dialog was open, it held on to focus: now the composer that was switched to gets it.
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
