import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const unreadQueries = {
  // Unread messages per Space, for the counters in the Space rail.
  counts: () => queryOptions($api.queryOptions("get", "/api/v1/account/unread")),
};
