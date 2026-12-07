import { $api } from "@/lib/api/client";

export const fileQueries = {
  // A file as the person may see it: name, size and status.
  detail: (spaceId: string, fileId: string) =>
    $api.queryOptions("get", "/api/v1/spaces/{spaceId}/files/{fileId}", { params: { path: { spaceId, fileId } } }),
};
