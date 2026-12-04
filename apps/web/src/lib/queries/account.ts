import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const accountQueries = {
  current: () => queryOptions($api.queryOptions("get", "/api/v1/account")),
};
