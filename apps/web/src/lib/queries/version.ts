import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const versionQueries = {
  current: () => queryOptions($api.queryOptions("get", "/api/version")),
};
