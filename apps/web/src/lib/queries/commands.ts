import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const commandQueries = {
  // Die Slash-Commands des Space mit Aufruf und Beschreibung in der Sprache des Accounts. Die Liste kommt vom Server, damit eigene Commands eines Space später ohne Änderung am Client erscheinen.
  list: (spaceId: string) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/commands", { params: { path: { spaceId } } }),
      staleTime: 5 * 60 * 1000,
    }),
};
