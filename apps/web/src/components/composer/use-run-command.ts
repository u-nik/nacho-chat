import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { $api } from "@/lib/api/client";
import { type CommandAttempt, nextAttempt } from "@/lib/command-attempt";
import { takesDraft } from "@/lib/command-draft";
import { sendScope } from "@/lib/queries/draft-store";
import { searchQueries } from "@/lib/queries/search";
import { applyMessage, dropConversation } from "@/lib/queries/sync";
import { searchAddress, searchRequest } from "@/lib/search";
import type { CommandReply, Space } from "@/types";

const COMMANDS_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/commands";

interface RunCommand {
  run: (text: string) => void;
  running: boolean;
  // What the last call failed on; the text then stays in the field.
  error: unknown;
  // What the command answers only to the person themselves.
  reply: CommandReply | null;
  // Clears reply and error: the person keeps writing.
  clear: () => void;
  // The text in the field has changed: what goes out next is a new command, even with the same wording.
  forget: () => void;
}

// Runs a slash command. Only the server knows what it means; the client passes the text on and shows what comes back: a
// message, a reply only for the person, the way into another conversation or into the search. `onDone`: the text has done
// its work; `draftGone` says that the server has deleted the draft with it.
export function useRunCommand(
  space: Space,
  conversationId: string,
  threadRootId: string | null,
  onDone: (draftGone: boolean) => void,
): RunCommand {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [reply, setReply] = useState<CommandReply | null>(null);
  // The last attempt, as long as it did not succeed and the text stayed in the field (nextAttempt).
  const attempt = useRef<CommandAttempt | null>(null);
  const { mutate, isPending, error, reset } = $api.useMutation("post", COMMANDS_PATH, {
    // In the queue of this conversation's messages (use-send-message): `/me` appears in the history where it was typed.
    scope: sendScope(conversationId),
    onSuccess: async (result, variables) => {
      const { path } = variables.params;
      if (attempt.current?.clientId === variables.body.clientId) {
        attempt.current = null;
      }
      if (result.message !== undefined) {
        applyMessage(queryClient, path.spaceId, result.message, true);
      }
      setReply(result.reply ?? null);
      onDone(takesDraft(result, { conversationId: path.conversationId, threadRootId }, space.membership.memberId));
      if (result.search !== undefined) {
        const address = searchAddress({ q: result.search });
        await navigate({ to: "/s/$slug/search", params: { slug: space.slug }, search: address });
        // Like every submit in the search field, a new search, even the same one again: the earlier matches do not know
        // about new messages.
        const request = searchRequest(address);
        if (request !== null) {
          void queryClient.invalidateQueries({
            queryKey: searchQueries.results(path.spaceId, request).queryKey,
            exact: true,
          });
        }
      } else if (result.left === true) {
        // First away from the view, then out of the list: otherwise the view would report that the conversation no
        // longer exists.
        await navigate({ to: "/s/$slug", params: { slug: space.slug }, replace: true });
        dropConversation(queryClient, path.spaceId, path.conversationId);
      } else if (result.conversationId !== undefined && result.conversationId !== path.conversationId) {
        await navigate({
          to: "/s/$slug/c/$conversationId",
          params: { slug: space.slug, conversationId: result.conversationId },
        });
      }
    },
  });
  return {
    run: (text) => {
      setReply(null);
      attempt.current = nextAttempt(attempt.current, text, () => crypto.randomUUID());
      const { clientId } = attempt.current;
      mutate({
        params: { path: { spaceId: space.id, conversationId } },
        body: { clientId, text, ...(threadRootId === null ? {} : { threadRootId }) },
      });
    },
    running: isPending,
    error,
    reply,
    clear: () => {
      setReply(null);
      reset();
    },
    forget: () => {
      attempt.current = null;
    },
  };
}
