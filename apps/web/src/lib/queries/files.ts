import { $api } from "@/lib/api/client";

export const fileQueries = {
  // Eine Datei, wie die Person sie sehen darf: Name, Größe und Status.
  detail: (spaceId: string, fileId: string) =>
    $api.queryOptions("get", "/api/v1/spaces/{spaceId}/files/{fileId}", { params: { path: { spaceId, fileId } } }),
};
