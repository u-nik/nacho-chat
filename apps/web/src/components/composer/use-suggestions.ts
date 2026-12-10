import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { EMOJI_SUGGESTIONS, SUGGESTIONS_MAX } from "@/constants/chat";
import { skinToneOf } from "@/lib/emoji";
import type { Trigger } from "@/lib/mentions";
import { canMentionChannel } from "@/lib/permissions";
import { commandQueries } from "@/lib/queries/commands";
import { conversationQueries } from "@/lib/queries/conversations";
import { emojiQueries } from "@/lib/queries/emoji";
import { memberQueries } from "@/lib/queries/members";
import {
  broadcastSuggestions,
  channelSuggestions,
  commandSuggestions,
  emojiSuggestions,
  memberSuggestions,
  type Suggestion,
  stillMatching,
} from "@/lib/suggestions";
import { useSettled } from "@/lib/use-settled";
import { useLocale } from "@/messages";
import type { Conversation, Space } from "@/types";

const NONE: Suggestion[] = [];

// What the suggestion list shows for what is typed at the caret. The server searches members; channels come from the
// person's list and the public ones of the Space, commands from the server, emoji from the language's data, in the skin
// tone the account prefers. The server is asked once the typing rests; until its answer is there, the list shows of the
// previous matches what still matches. If a fetch fails, the list stays empty: the field accepts the text anyway.
export function useSuggestions(space: Space, conversation: Conversation, trigger: Trigger | null): Suggestion[] {
  const locale = useLocale();
  const skinTone = skinToneOf(useSignedInAccount());
  const kind = trigger?.kind ?? null;
  const query = trigger?.query ?? "";
  const broadcast = canMentionChannel(space.membership.role, space.settings, conversation.kind);
  // Which list asks the server for what: the list and its text settle together, so that `@` followed by a name typed
  // quickly is one call.
  const searched = useMemo(() => (kind === "member" || kind === "channel" ? { kind, query } : null), [kind, query]);
  const asked = useSettled(searched);
  // The answer belongs to what is typed now.
  const current = asked !== null && asked === searched;

  const members = useQuery({
    ...memberQueries.search(space.id, asked?.query ?? ""),
    enabled: asked?.kind === "member",
    // While typing continues, the previous matches stay until the new ones are there.
    placeholderData: keepPreviousData,
  });
  // Read only: the sidebar holds the list of the person's conversations.
  const own = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  const browsed = useInfiniteQuery({
    ...conversationQueries.channels(space.id, asked?.query ?? ""),
    enabled: asked?.kind === "channel",
    placeholderData: keepPreviousData,
  });
  const emoji = useQuery({ ...emojiQueries.all(locale), enabled: kind === "emoji" });
  const commands = useQuery({ ...commandQueries.list(space.id), enabled: kind === "command" });

  return useMemo(() => {
    switch (kind) {
      case null:
        return NONE;
      case "member": {
        const found = members.data?.items ?? [];
        return [
          ...memberSuggestions(members.isPlaceholderData || !current ? stillMatching(found, query) : found),
          ...(broadcast ? broadcastSuggestions(query) : []),
        ].slice(0, SUGGESTIONS_MAX);
      }
      case "channel":
        return channelSuggestions(own.data?.items ?? [], browsed.data?.pages[0]?.items ?? [], query, SUGGESTIONS_MAX);
      case "emoji":
        return emojiSuggestions(emoji.data ?? [], query, skinTone, EMOJI_SUGGESTIONS);
      case "command":
        return commandSuggestions(commands.data?.items ?? [], query);
    }
  }, [
    kind,
    query,
    broadcast,
    current,
    skinTone,
    members.data,
    members.isPlaceholderData,
    own.data,
    browsed.data,
    emoji.data,
    commands.data,
  ]);
}
