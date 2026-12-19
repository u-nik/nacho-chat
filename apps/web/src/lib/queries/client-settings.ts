import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import type { ClientSettingKey } from "@/types";

export const clientSettingQueries = {
  // What the account keeps under a key for all of the person's devices (specification 3.16); without `etag` while it
  // keeps nothing there. Other devices change it without an event: it reloads after an interruption.
  one: (key: ClientSettingKey) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/account/client-settings/{key}", { params: { path: { key } } }),
      staleTime: Number.POSITIVE_INFINITY,
    }),
};
