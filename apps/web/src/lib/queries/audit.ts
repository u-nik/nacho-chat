import { infiniteQueryOptions } from "@tanstack/react-query";
import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import type { AuditRequest } from "@/lib/audit";
import { cursorQuery, cursorQueryOptions } from "./cursor";

const AUDIT_PATH = "/api/v1/spaces/{spaceId}/audit-events" satisfies keyof paths;

export const auditQueries = {
  // A Space's audit log as the filters narrow it, newest entry first, across the API's pages. No event keeps it current:
  // it loads every time the log opens and when the owner asks for it again.
  list: (spaceId: string, request: AuditRequest) =>
    infiniteQueryOptions({
      ...cursorQueryOptions(
        $api.queryOptions("get", AUDIT_PATH, { params: { path: { spaceId }, query: request } }).queryKey,
        async (cursor, signal) => {
          const { data } = await api.GET(AUDIT_PATH, {
            params: { path: { spaceId }, query: { ...request, ...cursorQuery(cursor) } },
            signal,
          });
          return data;
        },
      ),
      staleTime: 0,
    }),
};
