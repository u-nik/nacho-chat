import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const eventSubscriptionQueries = {
  // The event subscriptions of a bot, for whoever may manage bots (3.26). No event reloads them: they change through
  // this client, and the state of their calls through worker, which tells no browser.
  list: (spaceId: string, botId: string) =>
    queryOptions(
      $api.queryOptions("get", "/api/v1/spaces/{spaceId}/bots/{botId}/event-subscriptions", {
        params: { path: { spaceId, botId } },
      }),
    ),
  // The last calls of a subscription, the newest first, without their bodies.
  deliveries: (spaceId: string, botId: string, subscriptionId: string) =>
    queryOptions(
      $api.queryOptions(
        "get",
        "/api/v1/spaces/{spaceId}/bots/{botId}/event-subscriptions/{subscriptionId}/deliveries",
        {
          params: { path: { spaceId, botId, subscriptionId } },
        },
      ),
    ),
};
