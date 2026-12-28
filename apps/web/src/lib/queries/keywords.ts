import { queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { clientError } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import type { KeywordList } from "@/types";

const LIST_PATH = "/api/v1/spaces/{spaceId}/members/me/keywords" satisfies keyof paths;

export const keywordKeys = {
  all: () => ["keywords"] as const,
  list: (spaceId: string) => [...keywordKeys.all(), spaceId] as const,
};

export const keywordQueries = {
  // The person's own keywords in the Space (specification 3.14); nobody else's can be asked for.
  list: (spaceId: string) =>
    queryOptions({
      queryKey: keywordKeys.list(spaceId),
      queryFn: async ({ signal }): Promise<KeywordList> => {
        const { data } = await api.GET(LIST_PATH, { params: { path: { spaceId } }, signal });
        if (data === undefined) {
          throw clientError("unknown", "Response without body");
        }
        return data;
      },
      // Events keep it current (src/lib/realtime); it reloads after an interruption, not after a time.
      staleTime: Number.POSITIVE_INFINITY,
    }),
};
