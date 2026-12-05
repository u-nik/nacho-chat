import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { EMOJI_SUGGESTIONS, SUGGESTIONS_MAX } from "@/constants/chat";
import { searchEmoji } from "@/lib/emoji";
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
  memberSuggestions,
  type Suggestion,
  stillMatching,
} from "@/lib/suggestions";
import { useLocale } from "@/messages";
import type { Conversation, Space } from "@/types";

const NONE: Suggestion[] = [];

// Was die Auswahlliste zu dem zeigt, was an der Schreibmarke getippt wird. Mitglieder sucht der Server, Channels die eigene Liste und die öffentlichen des Space, Commands kommen vom Server, Emoji aus den Daten der Sprache. Scheitert ein Abruf, bleibt die Liste leer: Das Feld nimmt den Text auch so.
export function useSuggestions(space: Space, conversation: Conversation, trigger: Trigger | null): Suggestion[] {
  const locale = useLocale();
  const kind = trigger?.kind ?? null;
  const query = trigger?.query ?? "";
  const broadcast = canMentionChannel(space.membership.role, space.settings, conversation.kind);

  const members = useQuery({
    ...memberQueries.search(space.id, query),
    enabled: kind === "member",
    // Beim Weitertippen bleiben die bisherigen Treffer stehen, bis die neuen da sind.
    placeholderData: keepPreviousData,
  });
  // Nur lesen: Die Liste der eigenen Konversationen hält die Seitenleiste.
  const own = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  const browsed = useInfiniteQuery({
    ...conversationQueries.channels(space.id, query),
    enabled: kind === "channel",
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
          ...memberSuggestions(members.isPlaceholderData ? stillMatching(found, query) : found),
          ...(broadcast ? broadcastSuggestions(query) : []),
        ].slice(0, SUGGESTIONS_MAX);
      }
      case "channel":
        return channelSuggestions(own.data?.items ?? [], browsed.data?.pages[0]?.items ?? [], query, SUGGESTIONS_MAX);
      case "emoji":
        return searchEmoji(emoji.data ?? [], query, EMOJI_SUGGESTIONS).map((entry) => ({
          kind: "emoji",
          emoji: entry.emoji,
          label: entry.label,
        }));
      case "command":
        return commandSuggestions(commands.data?.items ?? [], query);
    }
  }, [
    kind,
    query,
    broadcast,
    members.data,
    members.isPlaceholderData,
    own.data,
    browsed.data,
    emoji.data,
    commands.data,
  ]);
}
