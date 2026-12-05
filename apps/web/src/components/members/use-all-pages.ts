import { useEffect } from "react";

interface PagedQuery {
  hasNextPage: boolean;
  isFetching: boolean;
  isError: boolean;
  isSuccess: boolean;
  fetchNextPage: () => unknown;
}

// Liest eine Liste, die seitenweise kommt, bis zum Ende weiter: für eine Auswahl, die im Browser sucht und deshalb alle Einträge braucht. Liefert, ob die Liste vollständig ist. Nach einem Fehler ruht das Nachladen, bis jemand es neu anstößt.
export function useAllPages(query: PagedQuery): boolean {
  const { hasNextPage, isFetching, isError, fetchNextPage } = query;
  useEffect(() => {
    if (hasNextPage && !isFetching && !isError) {
      void fetchNextPage();
    }
  }, [hasNextPage, isFetching, isError, fetchNextPage]);
  return query.isSuccess && !hasNextPage;
}
