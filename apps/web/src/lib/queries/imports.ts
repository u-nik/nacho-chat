import { infiniteQueryOptions, type QueryClient, queryOptions } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { $api, api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import { isImportMoving } from "@/lib/imports";
import { collectPages, prependListItem } from "@/lib/lists";
import type { SpaceImport } from "@/types";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const IMPORTS_PATH = "/api/v1/spaces/{spaceId}/imports" satisfies keyof paths;
const CHANNELS_PATH = "/api/v1/spaces/{spaceId}/imports/{importId}/channels" satisfies keyof paths;
const PEOPLE_PATH = "/api/v1/spaces/{spaceId}/imports/{importId}/people" satisfies keyof paths;

// No event tells how far an import is (docs/specification.md 3.34).
const MOVING_POLL_MS = 2000;

// The imports of a Space, for its owners.
export const importQueries = {
  // The latest first; while the server works on it, asked for again every few seconds.
  list: (spaceId: string) =>
    infiniteQueryOptions({
      ...cursorQueryOptions(
        $api.queryOptions("get", IMPORTS_PATH, { params: { path: { spaceId } } }).queryKey,
        async (cursor, signal) => {
          const { data } = await api.GET(IMPORTS_PATH, {
            params: { path: { spaceId }, query: cursorQuery(cursor) },
            signal,
          });
          return data;
        },
      ),
      refetchInterval: ({ state }) => {
        const latest = state.data?.pages[0]?.items[0];
        return latest !== undefined && isImportMoving(latest.status) ? MOVING_POLL_MS : false;
      },
    }),
  // The channels of an import, all of them: the owner chooses among them as a whole. Once the import has started, they
  // are the ones that were chosen, and once it is done they name the channel in the Space: hence the status in the key.
  channels: (spaceId: string, { id: importId, status }: Pick<SpaceImport, "id" | "status">) =>
    queryOptions({
      queryKey: [
        ...$api.queryOptions("get", CHANNELS_PATH, { params: { path: { spaceId, importId } } }).queryKey,
        status,
      ],
      queryFn: ({ signal }) =>
        collectPages(async (cursor) => {
          const { data } = await api.GET(CHANNELS_PATH, {
            params: { path: { spaceId, importId }, query: { ...cursorQuery(cursor), limit: LIMITS.pageSizeMax } },
            signal,
          });
          if (data === undefined) {
            throw clientError("unknown", "Response without body");
          }
          return data;
        }),
    }),
  // Who wrote something in the export, whoever wrote most first.
  people: (spaceId: string, importId: string) =>
    cursorQueryOptions(
      $api.queryOptions("get", PEOPLE_PATH, { params: { path: { spaceId, importId } } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET(PEOPLE_PATH, {
          params: { path: { spaceId, importId }, query: cursorQuery(cursor) },
          signal,
        });
        return data;
      },
    ),
};

// An import as an action answered: the list shows it without loading again. What is just being asked for may be older.
export async function putImport(queryClient: QueryClient, spaceId: string, entry: SpaceImport): Promise<void> {
  const { queryKey } = importQueries.list(spaceId);
  await queryClient.cancelQueries({ queryKey });
  queryClient.setQueryData(queryKey, (list) => prependListItem(list, entry));
}

export function reloadImports(queryClient: QueryClient, spaceId: string): void {
  void queryClient.invalidateQueries({ queryKey: importQueries.list(spaceId).queryKey });
}
