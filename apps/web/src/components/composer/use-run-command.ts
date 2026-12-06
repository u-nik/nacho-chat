import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { $api } from "@/lib/api/client";
import { type CommandAttempt, nextAttempt } from "@/lib/command-attempt";
import { searchQueries } from "@/lib/queries/search";
import { applyMessage, dropConversation } from "@/lib/queries/sync";
import { searchAddress, searchRequest } from "@/lib/search";
import type { CommandReply, Space } from "@/types";

const COMMANDS_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/commands";

interface RunCommand {
  run: (text: string) => void;
  running: boolean;
  // Woran der letzte Aufruf scheiterte; der Text bleibt dann im Feld stehen.
  error: unknown;
  // Was der Command nur der Person selbst antwortet.
  reply: CommandReply | null;
  // Räumt Antwort und Fehler weg: Die Person schreibt weiter.
  clear: () => void;
  // Der Text im Feld ist ein anderer geworden: Was als Nächstes hinausgeht, ist ein neuer Command, auch mit demselben Wortlaut.
  forget: () => void;
}

// Führt einen Slash-Command aus. Was er bedeutet, weiß nur der Server; der Client reicht den Text weiter und zeigt, was zurückkommt: eine Nachricht, eine Antwort nur für die Person, den Weg in eine andere Konversation oder in die Suche.
export function useRunCommand(
  space: Space,
  conversationId: string,
  threadRootId: string | null,
  onDone: () => void,
): RunCommand {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [reply, setReply] = useState<CommandReply | null>(null);
  // Der letzte Versuch, solange er nicht gelang und der Text im Feld stehen blieb (nextAttempt).
  const attempt = useRef<CommandAttempt | null>(null);
  const { mutate, isPending, error, reset } = $api.useMutation("post", COMMANDS_PATH, {
    // In der Reihe der Nachrichten dieser Konversation (use-send-message): `/me` steht im Verlauf, wo es getippt wurde.
    scope: { id: `send:${conversationId}` },
    onSuccess: async (result, variables) => {
      const { path } = variables.params;
      if (attempt.current?.clientId === variables.body.clientId) {
        attempt.current = null;
      }
      if (result.message !== undefined) {
        applyMessage(queryClient, path.spaceId, result.message, true);
      }
      setReply(result.reply ?? null);
      onDone();
      if (result.search !== undefined) {
        const address = searchAddress({ q: result.search });
        await navigate({ to: "/s/$slug/search", params: { slug: space.slug }, search: address });
        // Wie jedes Absenden im Suchfeld eine neue Suche, auch dieselbe noch einmal: Die Treffer von vorhin kennen neue Nachrichten nicht.
        const request = searchRequest(address);
        if (request !== null) {
          void queryClient.invalidateQueries({
            queryKey: searchQueries.results(path.spaceId, request).queryKey,
            exact: true,
          });
        }
      } else if (result.left === true) {
        // Erst weg von der Ansicht, dann aus der Liste: Sonst meldete sie, die Konversation gebe es nicht mehr.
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
