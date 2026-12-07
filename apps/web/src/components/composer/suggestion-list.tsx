import { AtSign } from "lucide-react";
import { useEffect, useRef } from "react";
import { Avatar } from "@/components/account/avatar";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { Command, CommandItem, CommandList } from "@/components/ui/command";
import type { Trigger } from "@/lib/mentions";
import { type Suggestion, suggestionKey } from "@/lib/suggestions";
import { useMessages } from "@/messages";

interface SuggestionListProps {
  kind: Trigger["kind"];
  items: readonly Suggestion[];
  // Der Eintrag, den Enter oder Tab einsetzt.
  activeKey: string | null;
  onActiveKey: (key: string) => void;
  // Die Kennungen der Liste und ihres aktiven Eintrags im Dokument: Das Textfeld nennt sie assistiven Techniken.
  onIds: (listId: string | null, activeId: string | null) => void;
  onPick: (suggestion: Suggestion) => void;
}

function SuggestionContent({ suggestion }: { suggestion: Suggestion }) {
  const texts = useMessages().composer.suggestions;
  switch (suggestion.kind) {
    case "member":
      return (
        <>
          <Avatar name={suggestion.name} src={suggestion.avatarUrl} size="sm" />
          <span className="truncate">{suggestion.name}</span>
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
          <span className="truncate text-caption text-muted">{suggestion.description}</span>
        </span>
      );
  }
}

// Die Auswahlliste über dem Eingabefeld. Der Fokus bleibt im Textfeld: Pfeiltasten, Enter und Tab kommen von dort, die Liste zeigt nur, was gewählt ist, und nimmt Klicks.
export function SuggestionList({ kind, items, activeKey, onActiveKey, onIds, onPick }: SuggestionListProps) {
  const texts = useMessages().composer.suggestions;
  const listRef = useRef<HTMLDivElement>(null);

  // Die Kennungen der Liste und ihrer Einträge vergibt cmdk selbst. Gesucht wird der Eintrag über das, wofür er steht: Als gewählt markiert cmdk ihn erst einen Durchgang später, und das Feld nennte den vorigen.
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
      data-testid="suggestions"
      data-kind={kind}
    >
      {/* Den Namen der Liste setzt cmdk aus `label`; ein `aria-label` überschriebe es. */}
      <CommandList ref={listRef} label={texts.label[kind]}>
        {items.map((suggestion) => {
          const key = suggestionKey(suggestion);
          return (
            <CommandItem
              key={key}
              value={key}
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
