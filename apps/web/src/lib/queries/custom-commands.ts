import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const customCommandQueries = {
  // The Space's own slash commands, the disabled ones included, for whoever may manage bots (3.10). `commands.changed`
  // reloads it.
  list: (spaceId: string) =>
    queryOptions(
      $api.queryOptions("get", "/api/v1/spaces/{spaceId}/custom-commands", { params: { path: { spaceId } } }),
    ),
};
