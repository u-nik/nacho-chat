import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { $api, api } from "@/lib/api/client";
import { clientError, hasErrorCode } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import { collectPages } from "@/lib/lists";
import type { Conversation, ConversationList, Space } from "@/types";
import { cursorQuery, cursorQueryOptions } from "./cursor";
import { loadSpaceBySlug } from "./spaces";

const CONVERSATIONS_PATH = "/api/v1/spaces/{spaceId}/conversations" satisfies keyof paths;
const CHANNELS_PATH = "/api/v1/spaces/{spaceId}/channels" satisfies keyof paths;
const CONVERSATION_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}" satisfies keyof paths;
const MEMBERS_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/members" satisfies keyof paths;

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
      $api.queryOptions("get", CONVERSATION_PATH, {
        params: { path: { spaceId, conversationId } },
      }),
    ),
  // Die öffentlichen Channels des Space nach Namen, seitenweise; `query` ist ein Teil des Namens, leer für alle.
  channels: (spaceId: string, query: string) =>
    cursorQueryOptions(
      $api.queryOptions("get", CHANNELS_PATH, { params: { path: { spaceId }, query: { query } } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(CHANNELS_PATH, {
          params: { path: { spaceId }, query: { ...cursorQuery(cursor), ...(query === "" ? {} : { query }) } },
          signal,
        });
        return data;
      },
    ),
  members: (spaceId: string, conversationId: string) =>
    cursorQueryOptions(
      $api.queryOptions("get", MEMBERS_PATH, { params: { path: { spaceId, conversationId } } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(MEMBERS_PATH, {
          params: { path: { spaceId, conversationId }, query: cursorQuery(cursor) },
          signal,
        });
        return data;
      },
    ),
};

export const conversationKeys = {
  // Die Listen aller Spaces: Nach einer Unterbrechung gilt keine mehr, die gerade niemand zeigt.
  lists: () => ["get", CONVERSATIONS_PATH] as const,
  // Die öffentlichen Channels eines Space unter jeder Suche.
  channels: (spaceId: string) => $api.queryOptions("get", CHANNELS_PATH, { params: { path: { spaceId } } }).queryKey,
  // Die Mitglieder aller Konversationen: Name und Status eines Mitglieds stehen in jeder, der es angehört.
  memberLists: () => ["get", MEMBERS_PATH] as const,
  // Alle einzeln geladenen Konversationen.
  details: () => ["get", CONVERSATION_PATH] as const,
};

// Der Name eines Channels, soweit der Cache ihn kennt: aus der eigenen Liste oder einzeln geladen (so zeigt ihn eine Nachricht, die auf ihn verweist).
export function cachedChannelName(queryClient: QueryClient, spaceId: string, conversationId: string): string | null {
  const listed = queryClient
    .getQueryData(conversationQueries.list(spaceId).queryKey)
    ?.items.find((entry) => entry.id === conversationId);
  const known = listed ?? queryClient.getQueryData(conversationQueries.detail(spaceId, conversationId).queryKey);
  return known?.name == null || known.name === "" ? null : known.name;
}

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
