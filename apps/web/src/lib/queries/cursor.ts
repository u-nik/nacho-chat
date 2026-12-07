import { infiniteQueryOptions, type QueryKey } from "@tanstack/react-query";
import { clientError } from "@/lib/api/errors";

interface CursorPage {
  nextCursor: string | null;
}

// API lists page through `cursor`: the last page's `nextCursor` fetches the next one, null ends the list.
export function cursorQueryOptions<TPage extends CursorPage, TKey extends QueryKey>(
  queryKey: TKey,
  fetchPage: (cursor: string | null, signal: AbortSignal) => Promise<TPage | undefined>,
) {
  return infiniteQueryOptions({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const page = await fetchPage(pageParam, signal);
      if (page === undefined) {
        throw clientError("unknown", "Response without body");
      }
      return page;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage: TPage) => lastPage.nextCursor,
  });
}

// Without a cursor the list starts from the beginning; the parameter is then omitted entirely.
export function cursorQuery(cursor: string | null): { cursor?: string } {
  return cursor === null ? {} : { cursor };
}
