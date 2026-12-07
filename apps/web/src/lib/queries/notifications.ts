import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const notificationQueries = {
  // Der öffentliche Schlüssel des Servers für Web Push; er ändert sich nur mit der Umgebung.
  pushConfiguration: () =>
    queryOptions({ ...$api.queryOptions("get", "/api/v1/push-configuration"), staleTime: Number.POSITIVE_INFINITY }),
  // Was die Benachrichtigung zu einer Nachricht zeigt. Der Text gilt für den Augenblick: Er wird jedes Mal geholt und nicht aufgehoben. Gefragt wird aus einem Tab, vor dem niemand sitzt: Dort ruht jede Wiederholung, bis er wieder vorn ist, und ein Abruf ohne Netz begänne gar nicht. Also ein Versuch, sofort; was scheitert, sagt die Seite allgemein.
  detail: (spaceId: string, messageId: string) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/notifications/{messageId}", {
        params: { path: { spaceId, messageId } },
      }),
      staleTime: 0,
      gcTime: 0,
      retry: false,
      networkMode: "always",
    }),
};
