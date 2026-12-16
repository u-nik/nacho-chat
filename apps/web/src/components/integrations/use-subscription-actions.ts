import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { withSubscription } from "@/lib/event-subscriptions";
import { eventSubscriptionQueries } from "@/lib/queries/event-subscriptions";
import { spaceQueries } from "@/lib/queries/spaces";
import { useMessages } from "@/messages";
import type { Bot, CreatedEventSubscription, EventSubscription, Space } from "@/types";

interface SubscriptionActions {
  remove: (subscription: EventSubscription) => void;
  enable: (subscription: EventSubscription) => void;
  test: (subscription: EventSubscription) => void;
  reissue: (subscription: EventSubscription) => void;
  // While an action is running, all of them are disabled.
  busy: boolean;
}

// What can be done about the subscriptions of a bot besides the form. Removing and a new secret end what the address
// relies on, so both ask first; enabling again is one click, and so is a test event. The new secret goes to
// onReissued, to be shown once.
export function useSubscriptionActions(
  space: Space,
  bot: Bot,
  onReissued: (created: CreatedEventSubscription) => void,
): SubscriptionActions {
  const texts = useMessages().integrations.subscriptions;
  const queryClient = useQueryClient();
  const listKey = eventSubscriptionQueries.list(space.id, bot.id).queryKey;
  const put = (saved: EventSubscription) =>
    queryClient.setQueryData(listKey, (list) =>
      list === undefined ? list : { items: withSubscription(list.items, saved) },
    );
  // After an error the server's state applies: what became of the subscription and whether the right remains.
  const reload = () => void queryClient.invalidateQueries({ queryKey: listKey });
  const reloadAfterError = () => {
    reload();
    void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
  };
  const reloadDeliveries = (subscriptionId: string) =>
    void queryClient.invalidateQueries({
      queryKey: eventSubscriptionQueries.deliveries(space.id, bot.id, subscriptionId).queryKey,
    });
  const path = (subscription: EventSubscription) => ({
    params: { path: { spaceId: space.id, botId: bot.id, subscriptionId: subscription.id } },
  });

  const removal = $api.useMutation(
    "delete",
    "/api/v1/spaces/{spaceId}/bots/{botId}/event-subscriptions/{subscriptionId}",
    {
      meta: { errorToast: texts.remove.failed },
      onSuccess: (_nothing, variables) => {
        const { subscriptionId } = variables.params.path;
        queryClient.setQueryData(listKey, (list) =>
          list === undefined ? list : { items: list.items.filter((entry) => entry.id !== subscriptionId) },
        );
        reload();
      },
      onError: reloadAfterError,
    },
  );
  const activation = $api.useMutation(
    "put",
    "/api/v1/spaces/{spaceId}/bots/{botId}/event-subscriptions/{subscriptionId}/activation",
    {
      meta: { errorToast: texts.enableFailed },
      onSuccess: (saved) => {
        put(saved);
        reload();
        reloadDeliveries(saved.id);
        toast.success(texts.enabled, { testId: "toast-subscription-enabled" });
      },
      onError: reloadAfterError,
    },
  );
  const testing = $api.useMutation(
    "post",
    "/api/v1/spaces/{spaceId}/bots/{botId}/event-subscriptions/{subscriptionId}/deliveries",
    {
      meta: { errorToast: texts.test.failed },
      onSuccess: (delivery, variables) => {
        reloadDeliveries(variables.params.path.subscriptionId);
        if (delivery.state === "delivered") {
          toast.success(texts.test.delivered, { testId: "toast-subscription-tested" });
        } else {
          toast.error(texts.test.notDelivered, { testId: "toast-subscription-test-failed" });
        }
      },
      onError: reloadAfterError,
    },
  );
  const reissue = $api.useMutation(
    "post",
    "/api/v1/spaces/{spaceId}/bots/{botId}/event-subscriptions/{subscriptionId}/secrets",
    {
      meta: { errorToast: texts.reissue.failed },
      onSuccess: (created) => {
        put(created.subscription);
        reload();
        onReissued(created);
      },
      onError: reloadAfterError,
    },
  );

  return {
    remove: async (subscription) => {
      const confirmed = await alert({
        title: texts.remove.title,
        description: texts.remove.text,
        confirm: texts.remove.confirm,
        tone: "danger",
      });
      if (confirmed) {
        removal.mutate(path(subscription), {
          onSuccess: () => toast.success(texts.remove.removed, { testId: "toast-subscription-removed" }),
        });
      }
    },
    enable: (subscription) => activation.mutate(path(subscription)),
    test: (subscription) => testing.mutate(path(subscription)),
    reissue: async (subscription) => {
      const confirmed = await alert({
        title: texts.reissue.title,
        description: texts.reissue.text,
        confirm: texts.reissue.confirm,
        tone: "danger",
      });
      if (confirmed) {
        reissue.mutate(path(subscription));
      }
    },
    busy: removal.isPending || activation.isPending || testing.isPending || reissue.isPending,
  };
}
