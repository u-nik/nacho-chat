import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { EMOJI_SUGGESTIONS, GROUP_SUGGESTIONS_MAX, SPACE_EMOJI_SUGGESTIONS, SUGGESTIONS_MAX } from "@/constants/chat";
import { skinToneOf } from "@/lib/emoji";
import type { Trigger } from "@/lib/mentions";
import { canMentionChannel, canMentionGroup, seesWholeSpace } from "@/lib/permissions";
import { commandQueries } from "@/lib/queries/commands";
import { conversationQueries } from "@/lib/queries/conversations";
import { customEmojiQueries } from "@/lib/queries/custom-emoji";
import { emojiQueries } from "@/lib/queries/emoji";
import { groupQueries } from "@/lib/queries/groups";
import { memberQueries } from "@/lib/queries/members";
import {
  broadcastSuggestions,
  channelSuggestions,
  choiceSuggestions,
  commandSuggestions,
  emojiSuggestions,
  groupSuggestions,
  memberSuggestions,
  mentionSuggestions,
  type Suggestion,
  stillMatching,
  withSpaceEmoji,
} from "@/lib/suggestions";
import { useSettled } from "@/lib/use-settled";
import { useLocale } from "@/messages";
import type { Conversation, Space } from "@/types";

const NONE: Suggestion[] = [];

// What the suggestion list shows for what is typed at the caret. The server searches members; groups (at most a few
// hundred per Space) come from the Space's list, channels from the person's list and the public ones of the Space,
// commands and what they offer as their argument from the server, emoji from the Space's list first and then from the language's data, in the skin tone the
// account prefers. The server is asked
// once the typing rests; until its answer is there, the list shows of the previous matches what still matches. If a
// fetch fails, the list stays empty: the field accepts the text anyway. A guest has no directory of channels and sees no
// group: for them, channels come from their own list alone, and the Space's groups are not asked for (3.3).
export function useSuggestions(space: Space, conversation: Conversation, trigger: Trigger | null): Suggestion[] {
  const locale = useLocale();
  const skinTone = skinToneOf(useSignedInAccount());
  const kind = trigger?.kind ?? null;
  const query = trigger?.query ?? "";
  const command = trigger?.command;
  const { role } = space.membership;
  // Which list asks the server for what: the list and its text settle together, so that `@` followed by a name typed
  // quickly is one call.
  const searched = useMemo(() => (kind === "member" || kind === "channel" ? { kind, query } : null), [kind, query]);
  const asked = useSettled(searched);
  // The answer belongs to what is typed now.
  const current = asked !== null && asked === searched;
  const broadcast = canMentionChannel(role, space.settings, conversation.kind);

  const members = useQuery({
    ...memberQueries.search(space.id, asked?.query ?? ""),
    enabled: asked?.kind === "member",
    // While typing continues, the previous matches stay until the new ones are there.
    placeholderData: keepPreviousData,
  });
  // A member who became a guest in this tab still has both in the cache: neither is theirs to use any more.
  const wholeSpace = seesWholeSpace(role);
  const groups = useQuery({ ...groupQueries.list(space.id), enabled: kind === "member" && wholeSpace });
  // Read only: the sidebar holds the list of the person's conversations.
  const own = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  const browsed = useInfiniteQuery({
    ...conversationQueries.channels(space.id, asked?.query ?? ""),
    enabled: asked?.kind === "channel" && wholeSpace,
    placeholderData: keepPreviousData,
  });
  const emoji = useQuery({ ...emojiQueries.all(locale), enabled: kind === "emoji" });
  const spaceEmoji = useQuery({ ...customEmojiQueries.list(space.id), enabled: kind === "emoji" });
  const commands = useQuery({ ...commandQueries.list(space.id), enabled: kind === "command" || kind === "choice" });

  return useMemo(() => {
    switch (kind) {
      case null:
        return NONE;
      case "member": {
        const found = members.data?.items ?? [];
        const mayMention = (group: { memberCount: number }) =>
          canMentionGroup(role, space.settings, conversation.kind, group.memberCount);
        return mentionSuggestions(
          memberSuggestions(members.isPlaceholderData || !current ? stillMatching(found, query) : found),
          groupSuggestions(wholeSpace ? (groups.data?.items ?? []) : [], query, mayMention),
          broadcast ? broadcastSuggestions(query) : [],
          SUGGESTIONS_MAX,
          GROUP_SUGGESTIONS_MAX,
        );
      }
      case "channel":
        return channelSuggestions(
          own.data?.items ?? [],
          wholeSpace ? (browsed.data?.pages[0]?.items ?? []) : [],
          query,
          SUGGESTIONS_MAX,
        );
      case "emoji":
        return withSpaceEmoji(
          spaceEmoji.data?.items ?? [],
          emojiSuggestions(emoji.data ?? [], query, skinTone, EMOJI_SUGGESTIONS),
          query,
          EMOJI_SUGGESTIONS,
          SPACE_EMOJI_SUGGESTIONS,
        );
      case "command":
        return commandSuggestions(commands.data?.items ?? [], query);
      case "choice":
        return choiceSuggestions(commands.data?.items ?? [], command, query);
    }
  }, [
    kind,
    query,
    command,
    role,
    wholeSpace,
    space.settings,
    conversation.kind,
    broadcast,
    current,
    skinTone,
    members.data,
    groups.data,
    members.isPlaceholderData,
    own.data,
    browsed.data,
    emoji.data,
    spaceEmoji.data,
    commands.data,
  ]);
}
