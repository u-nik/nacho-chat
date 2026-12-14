import { AtSign, UsersRound } from "lucide-react";
import { useEffect, useRef } from "react";
import { Avatar } from "@/components/account/avatar";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { BotBadge } from "@/components/members/bot-badge";
import { Command, CommandItem, CommandList } from "@/components/ui/command";
import type { Trigger } from "@/lib/mentions";
import { type Suggestion, suggestionKey } from "@/lib/suggestions";
import { useMessages } from "@/messages";

interface SuggestionListProps {
  kind: Trigger["kind"];
  items: readonly Suggestion[];
  // The entry that Enter or Tab inserts.
  activeKey: string | null;
  onActiveKey: (key: string) => void;
  // The IDs of the list and of its active entry in the document: the text field names them to assistive technologies.
  onIds: (listId: string | null, activeId: string | null) => void;
  onPick: (suggestion: Suggestion) => void;
}

function SuggestionContent({ suggestion }: { suggestion: Suggestion }) {
  const texts = useMessages().composer.suggestions;
  switch (suggestion.kind) {
    case "member":
      return (
        <>
          <Avatar id={suggestion.id} name={suggestion.name} src={suggestion.avatarUrl} size="sm" />
          <span className="truncate">{suggestion.name}</span>
          <BotBadge kind={suggestion.bot ? "bot" : "person"} />
        </>
      );
    case "group":
      return (
        <>
          <span className="flex size-8 shrink-0 items-center justify-center">
            <UsersRound aria-hidden="true" />
          </span>
          {/* The handle is what gets inserted: it keeps its room before the description does. */}
          <span className="max-w-2/3 shrink-0 truncate">@{suggestion.handle}</span>
          <span className="min-w-0 truncate text-caption text-muted">
            {texts.group(suggestion.name, suggestion.memberCount)}
          </span>
        </>
      );
    case "broadcast":
      return (
        <>
          <span className="flex size-8 shrink-0 items-center justify-center">
            <AtSign aria-hidden="true" />
          </span>
          <span>@{suggestion.scope}</span>
          <span className="truncate text-caption text-muted">{texts.broadcast[suggestion.scope]}</span>
        </>
      );
    case "channel":
      return (
        <>
          <ConversationIcon kind={suggestion.private ? "private" : "public"} />
          <span className="truncate">{suggestion.name}</span>
        </>
      );
    case "emoji":
      return (
        <>
          <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center text-title">
            {suggestion.emoji}
          </span>
          <span className="truncate">{suggestion.label}</span>
        </>
      );
    case "command":
      return (
        <span className="flex min-w-0 flex-col py-1">
          <span className="truncate font-mono text-code">{suggestion.usage}</span>
          <span className="truncate text-caption text-muted">
            {suggestion.bot === null
              ? suggestion.description
              : texts.commandBot(suggestion.description, suggestion.bot)}
          </span>
        </span>
      );
  }
}

// The suggestion list above the composer. Focus stays in the text field: arrow keys, Enter and Tab come from there; the
// list only shows what is selected and takes clicks.
export function SuggestionList({ kind, items, activeKey, onActiveKey, onIds, onPick }: SuggestionListProps) {
  const texts = useMessages().composer.suggestions;
  const listRef = useRef<HTMLDivElement>(null);

  // cmdk assigns the IDs of the list and its entries itself. The entry is looked up by what it stands for: cmdk marks
  // it as selected only one pass later, and the field would name the previous one.
  useEffect(() => {
    const list = listRef.current;
    const entries = activeKey === null || list === null ? [] : [...list.querySelectorAll("[cmdk-item]")];
    const active = entries.find((entry) => entry.getAttribute("data-key") === activeKey);
    onIds(list?.id ?? null, active?.id ?? null);
  }, [activeKey, onIds]);

  return (
    <Command
      label={texts.label[kind]}
      shouldFilter={false}
      value={activeKey ?? ""}
      onValueChange={onActiveKey}
      // Focus stays in the text field, even on a click or a tap into the list.
      onMouseDown={(event) => event.preventDefault()}
      data-testid="suggestions"
      data-kind={kind}
    >
      {/* cmdk sets the list's name from `label`; an `aria-label` would override it. */}
      <CommandList ref={listRef} label={texts.label[kind]}>
        {items.map((suggestion) => {
          const key = suggestionKey(suggestion);
          return (
            <CommandItem
              key={key}
              value={key}
              // Above the keyboard the rows are 48 px; the selected one also carries a bar, with any pointer.
              className="pointer-coarse:min-h-12 data-[selected=true]:before:absolute data-[selected=true]:before:inset-y-2 data-[selected=true]:before:left-1 data-[selected=true]:before:w-1 data-[selected=true]:before:rounded-full data-[selected=true]:before:bg-foreground"
              onSelect={() => onPick(suggestion)}
              data-testid="suggestion"
              data-kind={suggestion.kind}
              data-key={key}
            >
              <SuggestionContent suggestion={suggestion} />
            </CommandItem>
          );
        })}
      </CommandList>
    </Command>
  );
}
