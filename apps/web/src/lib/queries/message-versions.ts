import { $api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";

const VERSIONS_PATH =
  "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages/{messageId}/versions" satisfies keyof paths;

export const messageVersionQueries = {
  // Every text a message of one's own had, the current one included; the server answers nobody but its author.
  list: (spaceId: string, conversationId: string, messageId: string) =>
    $api.queryOptions("get", VERSIONS_PATH, { params: { path: { spaceId, conversationId, messageId } } }),
};
