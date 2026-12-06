import { queryOptions } from "@tanstack/react-query";
import { $api, api } from "@/lib/api/client";
import { cursorQuery, cursorQueryOptions } from "./cursor";

// Methode und Pfad, unter denen `$api.useMutation` das Löschen des eigenen Accounts führt (sein Schlüssel ist [method, path], wie beim Zurückziehen von Einladungen); useDeleteAccount ruft damit auf, useRealtime fragt danach.
export const ACCOUNT_DELETION_MUTATION = ["put", "/api/v1/account/deletion"] as const;

export const accountQueries = {
  current: () => queryOptions($api.queryOptions("get", "/api/v1/account")),
  // Wer letzter Owner ist, kann sich bis zum Öffnen des Dialogs geändert haben: Jedes Öffnen fragt neu.
  deletion: () => queryOptions({ ...$api.queryOptions("get", "/api/v1/account/deletion"), staleTime: 0, gcTime: 0 }),
  invitations: () =>
    cursorQueryOptions($api.queryOptions("get", "/api/v1/account/invitations").queryKey, async (cursor, signal) => {
      const { data } = await api.GET("/api/v1/account/invitations", { params: { query: cursorQuery(cursor) }, signal });
      return data;
    }),
};
