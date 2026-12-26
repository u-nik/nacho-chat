import type { QueryKey } from "@tanstack/react-query";
import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import type { FileFilter } from "@/lib/conversation-files";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const FILES_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/files" satisfies keyof paths;

export const conversationFileQueries = {
  // The files of a conversation, the newest message first (specification 3.33). What messages bring and take is written
  // into it (sync.ts).
  list: (spaceId: string, conversationId: string, filter: FileFilter) =>
    cursorQueryOptions(
      $api.queryOptions("get", FILES_PATH, { params: { path: { spaceId, conversationId }, query: filter } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(FILES_PATH, {
          params: { path: { spaceId, conversationId }, query: { ...filter, ...cursorQuery(cursor) } },
          signal,
        });
        return data;
      },
    ),
};

type ListKey = ReturnType<typeof conversationFileQueries.list>["queryKey"];

export const conversationFileKeys = {
  all: () => ["get", FILES_PATH] as const,
  // The lists of every conversation of a Space.
  ofSpace: (spaceId: string) => ["get", FILES_PATH, { params: { path: { spaceId } } }] as const,
  // Every list of a conversation's files, whatever it shows.
  of: (spaceId: string, conversationId: string) =>
    ["get", FILES_PATH, { params: { path: { spaceId, conversationId } } }] as const,
  // What the list under this key shows. For a key that `of` finds.
  filterOf: (queryKey: QueryKey): FileFilter => (queryKey as ListKey)[2]?.params.query ?? {},
};
