import { AtSign, UsersRound } from "lucide-react";
import { useEffect, useRef } from "react";
import { Avatar } from "@/components/account/avatar";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { CustomEmojiImage } from "@/components/emoji/custom-emoji-image";
import { BotBadge } from "@/components/members/bot-badge";
import { CustomStatusNote } from "@/components/members/custom-status-note";
import { ExternalMark } from "@/components/members/external-mark";
import { GuestMark } from "@/components/members/guest-mark";
import { MemberPresence } from "@/components/members/member-presence";
import { PausedMark } from "@/components/members/paused-mark";
import { Command, CommandItem, CommandList } from "@/components/ui/command";
import { Dotted } from "@/components/ui/dotted";
import type { Trigger } from "@/lib/mentions";
import { markMatch, type Suggestion, suggestionKey } from "@/lib/suggestions";
import { useMessages } from "@/messages";

interface SuggestionListProps {
  kind: Trigger["kind"];
  // What was typed after the trigger.
  query: string;
  // The Space of the members in the list.
  spaceId: string;
  items: readonly Suggestion[];
  // The entry that Enter or Tab inserts.
  activeKey: string | null;
  onActiveKey: (key: string) => void;
  // The IDs of the list and of its active entry in the document: the text field names them to assistive technologies.
  onIds: (listId: string | null, activeId: string | null) => void;
  onPick: (suggestion: Suggestion) => void;
}

// A name with what was typed in bold, where it occurs. Bold, not `bolder`: on a label at 550 that would be 900.
function Marked({ text, query }: { text: string; query: string }) {
  const { before, match, after } = markMatch(text, query);
  return (
    <>
      {before}
      {match !== "" && <b className="font-bold">{match}</b>}
      {after}
    </>
  );
}

// The circle in place of an avatar, for a group or for everyone.
const MARK = "flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-surface-raised";

interface SuggestionContentProps {
  suggestion: Suggestion;
  query: string;
  spaceId: string;
  // The entry that Enter or Tab inserts, and the pointer is on.
  active: boolean;
}

function SuggestionContent({ suggestion, query, spaceId, active }: SuggestionContentProps) {
  const texts = useMessages().composer.suggestions;
  switch (suggestion.kind) {
    case "member":
      return (
        <>
          <span className="relative flex shrink-0">
            <Avatar id={suggestion.id} name={suggestion.name} src={suggestion.avatarUrl} size="sm" />
            {/* At the avatar's corner, as everywhere (`badge`). The row sizes its icons at 16 px; the moon for away keeps
                its 10 px (`>` outranks it, being later). Somebody of another Space has no status here (3.27). */}
            {suggestion.externalSpace === null && (
              <MemberPresence
                spaceId={spaceId}
                memberId={suggestion.id}
                badge
                className="absolute -right-1 -bottom-1 [&>svg]:size-2.5"
              />
            )}
          </span>
          <span className="truncate">
            <Marked text={suggestion.name} query={query} />
          </span>
          {suggestion.externalSpace === null && <PausedMark spaceId={spaceId} memberId={suggestion.id} />}
          <BotBadge kind={suggestion.bot ? "bot" : "person"} />
          <GuestMark guest={suggestion.guest} />
          <ExternalMark space={suggestion.externalSpace} />
          <CustomStatusNote status={suggestion.customStatus} />
        </>
      );
    case "group":
      // Members have no handle; a group is typed by its handle and gets a second line.
      return (
        <>
          <span className={MARK}>
            <UsersRound aria-hidden="true" />
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="truncate">
              @<Marked text={suggestion.handle} query={query} />
            </span>
            <span className="truncate text-caption text-muted" data-testid="suggestion-detail">
              <Dotted
                parts={[texts.group({ name: suggestion.name }), texts.memberCount({ count: suggestion.memberCount })]}
              />
            </span>
          </span>
        </>
      );
    case "broadcast":
      return (
        <>
          <span className={MARK}>
            <AtSign aria-hidden="true" />
          </span>
          <span>
            @<Marked text={suggestion.scope} query={query} />
          </span>
          <span className="truncate text-caption text-muted">{texts.broadcast[suggestion.scope]}</span>
        </>
      );
    case "channel":
      return (
        <>
          <ConversationIcon kind={suggestion.private ? "private" : "public"} />
          <span className="truncate">
            <Marked text={suggestion.name} query={query} />
          </span>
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
    case "customEmoji":
      return (
        <>
          <span className="flex size-8 shrink-0 items-center justify-center">
            <CustomEmojiImage emoji={suggestion} size="picker" decorative moving={active} />
          </span>
          <span className="truncate">
            :<Marked text={suggestion.name} query={query} />:
          </span>
          <span className="truncate text-caption text-muted">{texts.spaceEmoji}</span>
        </>
      );
    case "command":
      return (
        <span className="flex min-w-0 flex-col py-1">
          <span className="truncate font-mono text-code">{suggestion.usage}</span>
          <span className="truncate text-caption text-muted">
            {suggestion.bot === null ? (
              suggestion.description
            ) : (
              <Dotted
                parts={
                  suggestion.description === ""
                    ? [texts.commandBot({ bot: suggestion.bot })]
                    : [suggestion.description, texts.commandBotAfter({ bot: suggestion.bot })]
                }
              />
            )}
          </span>
        </span>
      );
    case "choice":
      return (
        <>
          <span className="truncate font-mono text-code">
            <Marked text={suggestion.value} query={query} />
          </span>
          <span className="truncate text-caption text-muted">{suggestion.label}</span>
        </>
      );
  }
}

// The suggestion list above the composer. Focus stays in the text field: arrow keys, Enter and Tab come from there; the
// list only shows what is selected and takes clicks.
export function SuggestionList({
  kind,
  query,
  spaceId,
  items,
  activeKey,
  onActiveKey,
  onIds,
  onPick,
}: SuggestionListProps) {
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
      {/* The list has its name already; the heading shows it. */}
      <p
        aria-hidden="true"
        className="px-4 pt-2 pb-1 text-caption font-semibold text-muted"
        data-testid="suggestions-heading"
      >
        {texts.heading[kind]}
      </p>
      {/* cmdk sets the list's name from `label`; an `aria-label` would override it. */}
      <CommandList ref={listRef} label={texts.label[kind]} className="p-0 pb-1">
        {items.map((suggestion) => {
          const key = suggestionKey(suggestion);
          return (
            <CommandItem
              key={key}
              value={key}
              // The rows reach from edge to edge, 48 px tall above the keyboard; the selected one also carries a bar at
              // the left edge, over its full height, with any pointer.
              className="gap-3 rounded-none px-4 py-1 pointer-coarse:min-h-12 data-[selected=true]:before:absolute data-[selected=true]:before:inset-y-0 data-[selected=true]:before:left-0 data-[selected=true]:before:w-1 data-[selected=true]:before:bg-foreground"
              onSelect={() => onPick(suggestion)}
              data-testid="suggestion"
              data-kind={suggestion.kind}
              data-key={key}
            >
              <SuggestionContent suggestion={suggestion} query={query} spaceId={spaceId} active={key === activeKey} />
            </CommandItem>
          );
        })}
      </CommandList>
    </Command>
  );
}
