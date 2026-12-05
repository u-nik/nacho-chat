import { infiniteQueryOptions, type QueryKey } from "@tanstack/react-query";
import { clientError } from "@/lib/api/errors";

interface CursorPage {
  nextCursor: string | null;
}

// Listen der API blättern über `cursor`: `nextCursor` der letzten Seite holt die nächste, null beendet die Liste.
export function cursorQueryOptions<TPage extends CursorPage, TKey extends QueryKey>(
  queryKey: TKey,
  fetchPage: (cursor: string | null, signal: AbortSignal) => Promise<TPage | undefined>,
) {
  return infiniteQueryOptions({
    queryKey,
    queryFn: async ({ pageParam, signal }) => {
      const page = await fetchPage(pageParam, signal);
      if (page === undefined) {
        throw clientError("unknown", "Antwort ohne Körper");
      }
      return page;
    },
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage: TPage) => lastPage.nextCursor,
  });
}

// Ohne Cursor beginnt die Liste von vorn; der Parameter fehlt dann ganz.
export function cursorQuery(cursor: string | null): { cursor?: string } {
  return cursor === null ? {} : { cursor };
}
