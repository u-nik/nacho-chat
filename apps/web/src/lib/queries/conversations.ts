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

// Sidebar, counters and start view need all of the person's own conversations in the Space; the cache therefore holds
// the whole list. Startup brings its first page.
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
      throw clientError("unknown", "Response without body");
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
  // The Space's public channels by name, page by page; `query` is part of the name, empty for all.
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
  // The lists of all Spaces: after an interruption, none that nobody is showing is valid any more.
  lists: () => ["get", CONVERSATIONS_PATH] as const,
  // The public channels of a Space under every search.
  channels: (spaceId: string) => $api.queryOptions("get", CHANNELS_PATH, { params: { path: { spaceId } } }).queryKey,
  // The members of all conversations: a member's name and status appear in every conversation the member belongs to.
  memberLists: () => ["get", MEMBERS_PATH] as const,
  // The members of the conversations of one Space.
  memberListsOf: (spaceId: string) => ["get", MEMBERS_PATH, { params: { path: { spaceId } } }] as const,
  // All conversations loaded individually.
  details: () => ["get", CONVERSATION_PATH] as const,
};

// A channel's name as far as the cache knows it: from the person's own list or loaded individually (that is how a
// message that refers to the channel shows it).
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

// For loaders: the conversation for the address, from the person's own list or individually (a public channel one does
// not belong to). "missing": it does not exist for the person. null: the Space is missing or loading failed; the view
// shows both itself.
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
