import { queryOptions } from "@tanstack/react-query";
import { $api, api } from "@/lib/api/client";
import { cursorQuery, cursorQueryOptions } from "./cursor";

// Method and path under which `$api.useMutation` tracks the deletion of one's own account (its key is [method, path],
// as for withdrawing invitations); useDeleteAccount calls with them, useRealtime checks for it.
export const ACCOUNT_DELETION_MUTATION = ["put", "/api/v1/account/deletion"] as const;

export const accountQueries = {
  current: () => queryOptions($api.queryOptions("get", "/api/v1/account")),
  // Who is the last Owner may have changed by the time the dialog opens: every opening asks again.
  deletion: () => queryOptions({ ...$api.queryOptions("get", "/api/v1/account/deletion"), staleTime: 0, gcTime: 0 }),
  // The sign-in of the account where Nacho signs people in itself (docs/specification.md 5.3).
  security: () => queryOptions($api.queryOptions("get", "/api/v1/account/security")),
  // The applications the person connected (docs/specification.md 3.30). They change without this page and without an
  // event: whoever has just connected one comes back to this tab from the page that asked, so that it loads again then.
  connectedApplications: () =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/account/connected-applications"),
      staleTime: 0,
      refetchOnWindowFocus: true,
    }),
  // What an application asks for on the page that connects it. Which Spaces are open to it and how the person confirms
  // may have changed since: every opening asks again.
  applicationRequest: (request: string) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/account/application-request", { params: { query: { request } } }),
      staleTime: 0,
      gcTime: 0,
    }),
  invitations: () =>
    cursorQueryOptions($api.queryOptions("get", "/api/v1/account/invitations").queryKey, async (cursor, signal) => {
      const { data } = await api.GET("/api/v1/account/invitations", { params: { query: cursorQuery(cursor) }, signal });
      return data;
    }),
};

// The account as the server has it at this moment, past the cache and without changing it: for a decision that must
// not go by what this page loaded earlier (src/lib/desktop-notifier.ts).
export async function readAccountNow() {
  const { data } = await api.GET("/api/v1/account");
  return data;
}
