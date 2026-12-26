import { queryOptions } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { clientError, hasErrorCode } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import type { KeywordList } from "@/types";

const LIST_PATH = "/api/v1/spaces/{spaceId}/members/me/keywords" satisfies keyof paths;

export const keywordKeys = {
  all: () => ["keywords"] as const,
  list: (spaceId: string) => [...keywordKeys.all(), spaceId] as const,
};

export const keywordQueries = {
  // The person's own keywords in the Space (specification 3.14); nobody else's can be asked for. null where the server
  // does not know the route yet (a pod of the previous release, specification section 9): that is an answer, not a
  // failure.
  list: (spaceId: string) =>
    queryOptions({
      queryKey: keywordKeys.list(spaceId),
      queryFn: async ({ signal }): Promise<KeywordList | null> => {
        try {
          const { data } = await api.GET(LIST_PATH, { params: { path: { spaceId } }, signal });
          if (data === undefined) {
            throw clientError("unknown", "Response without body");
          }
          return data;
        } catch (error) {
          if (hasErrorCode(error, "not_found")) {
            return null;
          }
          throw error;
        }
      },
      // Events keep it current (src/lib/realtime); it reloads after an interruption, not after a time.
      staleTime: Number.POSITIVE_INFINITY,
    }),
};
