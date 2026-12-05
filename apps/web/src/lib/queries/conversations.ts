import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { $api, api } from "@/lib/api/client";
import { clientError, hasErrorCode } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import { collectPages } from "@/lib/lists";
import type { Conversation, ConversationList, Space } from "@/types";
import { cursorQuery } from "./cursor";
import { loadSpaceBySlug } from "./spaces";

const CONVERSATIONS_PATH = "/api/v1/spaces/{spaceId}/conversations" satisfies keyof paths;

// Seitenleiste, Zähler und Startansicht brauchen alle eigenen Konversationen des Space; der Cache hält deshalb die ganze Liste. Der Start bringt ihre erste Seite mit.
export async function fetchConversations(
  spaceId: string,
  signal?: AbortSignal,
  firstPage?: ConversationList,
): Promise<ConversationList> {
  const items = await collectPages(async (cursor) => {
    const { data } = await api.GET(CONVERSATIONS_PATH, {
      params: { path: { spaceId }, query: { ...cursorQuery(cursor), limit: LIMITS.pageSizeMax } },
      ...(signal === undefined ? {} : { signal }),
    });
    if (data === undefined) {
      throw clientError("unknown", "Antwort ohne Körper");
    }
    return data;
  }, firstPage);
  return { items, nextCursor: null };
}

export const conversationQueries = {
  list: (spaceId: string) =>
    queryOptions({
      queryKey: $api.queryOptions("get", CONVERSATIONS_PATH, { params: { path: { spaceId } } }).queryKey,
      queryFn: ({ signal }) => fetchConversations(spaceId, signal),
    }),
  detail: (spaceId: string, conversationId: string) =>
    queryOptions(
      $api.queryOptions("get", "/api/v1/spaces/{spaceId}/conversations/{conversationId}", {
        params: { path: { spaceId, conversationId } },
      }),
    ),
};

export const conversationKeys = {
  // Die Listen aller Spaces: Nach einer Unterbrechung gilt keine mehr, die gerade niemand zeigt.
  lists: () => ["get", CONVERSATIONS_PATH] as const,
  // Die Mitglieder einer Konversation, wer immer sie zeigt.
  members: (spaceId: string, conversationId: string) =>
    $api.queryOptions("get", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/members", {
      params: { path: { spaceId, conversationId } },
    }).queryKey,
};

export interface LoadedConversation {
  space: Space;
  conversation: Conversation;
}

// Für Loader: die Konversation zur Adresse, aus der eigenen Liste oder einzeln (ein öffentlicher Channel, dem man nicht angehört). "missing": Es gibt sie für die Person nicht. null: Der Space fehlt oder das Laden scheiterte; beides zeigt die Ansicht selbst.
export async function loadConversation(
  queryClient: QueryClient,
  slug: string,
  conversationId: string,
): Promise<LoadedConversation | "missing" | null> {
  const space = await loadSpaceBySlug(queryClient, slug);
  if (space === null || space.deletion != null) {
    return null;
  }
  try {
    const list = await queryClient.ensureQueryData(conversationQueries.list(space.id));
    const conversation =
      list.items.find((entry) => entry.id === conversationId) ??
      (await queryClient.ensureQueryData(conversationQueries.detail(space.id, conversationId)));
    return { space, conversation };
  } catch (error) {
    return hasErrorCode(error, "not_found") || hasErrorCode(error, "invalid_request") ? "missing" : null;
  }
}
