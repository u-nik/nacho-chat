import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { $api } from "@/lib/api/client";
import { applyMessage, dropConversation } from "@/lib/queries/sync";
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
}

// Führt einen Slash-Command aus. Was er bedeutet, weiß nur der Server; der Client reicht den Text weiter und zeigt, was zurückkommt: eine Nachricht, eine Antwort nur für die Person, oder den Weg in eine andere Konversation.
export function useRunCommand(
  space: Space,
  conversationId: string,
  threadRootId: string | null,
  onDone: () => void,
): RunCommand {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [reply, setReply] = useState<CommandReply | null>(null);
  // Der letzte Versuch, solange er nicht gelang: Derselbe Text geht unter derselben Kennung noch einmal hinaus. Kam der erste doch an und nur die Antwort nicht, legt der Server keine zweite Nachricht an.
  const attempt = useRef<{ text: string; clientId: string } | null>(null);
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
      if (result.left === true) {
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
      const clientId = attempt.current?.text === text ? attempt.current.clientId : crypto.randomUUID();
      attempt.current = { text, clientId };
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
  };
}
