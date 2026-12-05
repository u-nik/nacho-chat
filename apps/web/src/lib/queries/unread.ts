import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const unreadQueries = {
  // Ungelesenes je Space, für die Zähler in der Space-Leiste.
  counts: () => queryOptions($api.queryOptions("get", "/api/v1/account/unread")),
};
