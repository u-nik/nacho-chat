import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { LIMITS } from "@/constants/limits";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { formatList } from "@/lib/format";
import { memberLabel } from "@/lib/members";
import { conversationQueries } from "@/lib/queries/conversations";
import { workflowKeys, workflowQueries } from "@/lib/queries/workflows";
import { useLocale, useMessages } from "@/messages";
import type { ChannelWorkflow, Space, WorkflowTrigger } from "@/types";
import type { ShownAddress } from "./workflow-address";

interface ActivationTarget {
  workflowId: string;
  // The bot that joins the channel, by name: the confirmation names it.
  botName: string;
  // The hosts its web request steps call and whether they send the text of messages: the confirmation says so.
  hosts: readonly string[];
  sendsMessageText: boolean;
  // How the channel's list shows it once it is switched on there; none for a draft, which that list leaves out.
  listed: ChannelWorkflow | null;
  // The trigger as saved: with `webhook`, switching on gives the workflow an address in the channel.
  trigger: WorkflowTrigger;
}

interface ActivationActions {
  // Asks first: the workflow's bot joins the channel.
  activate: (target: ActivationTarget, conversationId: string, channelName: string) => void;
  deactivate: (workflowId: string, conversationId: string) => void;
  // "New address" for a workflow with the trigger `webhook`, after a confirmation: the old address stops at once.
  readdress: (
    target: Pick<ActivationTarget, "workflowId" | "trigger">,
    conversationId: string,
    channelName: string,
    first: boolean,
  ) => void;
  busy: boolean;
  // Switching on or "New address" is on its way: its answer may hold an address, which no later answer has.
  issuing: boolean;
}

// Switching a workflow on and off in a channel, from its editor or from the channel's dialog, and giving it a new
// address there. Afterwards the lists that show it reload: the workflow's channels, the channel's workflows, the
// workflow with its count, the channel's members. An address is in that one answer only: `onAddress` shows it.
export function useActivationActions(space: Space, onAddress?: (address: ShownAddress) => void): ActivationActions {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.workflows.channels;
  const queryClient = useQueryClient();
  const changed = (workflowId: string, conversationId: string) => {
    void queryClient.invalidateQueries({ queryKey: workflowQueries.channels(space.id, workflowId).queryKey });
    void queryClient.invalidateQueries({ queryKey: workflowQueries.inChannel(space.id, conversationId).queryKey });
    void queryClient.invalidateQueries({ queryKey: workflowQueries.detail(space.id, workflowId).queryKey });
    void queryClient.invalidateQueries({ queryKey: workflowKeys.ofSpace(space.id) });
  };
  const errorTexts = {
    limit_reached: texts.limitReached({
      perWorkflow: LIMITS.channelsPerWorkflow,
      perChannel: LIMITS.workflowsPerChannel,
    }),
  };

  const activation = $api.useMutation(
    "put",
    "/api/v1/spaces/{spaceId}/workflows/{workflowId}/channels/{conversationId}",
    {
      meta: { errorToast: texts.activateFailed, errorTexts },
      onSuccess: (activation, variables) => {
        const { workflowId, conversationId } = variables.params.path;
        // The editor lists it at once, and its picker no longer offers the channel. The address stays out of the list:
        // only the notice that shows it once holds it.
        const { url: _address, ...entry } = activation;
        queryClient.setQueryData(workflowQueries.channels(space.id, workflowId).queryKey, (list) =>
          list === undefined || list.items.some((item) => item.id === entry.id)
            ? list
            : { ...list, items: [...list.items, entry] },
        );
        changed(workflowId, conversationId);
        // The bot is in the channel now.
        void queryClient.invalidateQueries({
          queryKey: conversationQueries.members(space.id, conversationId).queryKey,
        });
      },
      onError: (_, variables) => changed(variables.params.path.workflowId, variables.params.path.conversationId),
    },
  );
  const deactivation = $api.useMutation(
    "delete",
    "/api/v1/spaces/{spaceId}/workflows/{workflowId}/channels/{conversationId}",
    {
      meta: { errorToast: texts.deactivateFailed },
      onSuccess: (_, variables) => {
        const { workflowId, conversationId } = variables.params.path;
        queryClient.setQueryData(workflowQueries.channels(space.id, workflowId).queryKey, (list) =>
          list === undefined
            ? list
            : { ...list, items: list.items.filter((entry) => entry.conversationId !== conversationId) },
        );
        queryClient.setQueryData(workflowQueries.inChannel(space.id, conversationId).queryKey, (list) =>
          list === undefined ? list : { items: list.items.filter((entry) => entry.id !== workflowId) },
        );
        changed(workflowId, conversationId);
        toast.success(texts.deactivated, { testId: "toast-workflow-deactivated" });
      },
      onError: (_, variables) => changed(variables.params.path.workflowId, variables.params.path.conversationId),
    },
  );

  const readdressing = $api.useMutation(
    "post",
    "/api/v1/spaces/{spaceId}/workflows/{workflowId}/channels/{conversationId}/addresses",
    {
      meta: { errorToast: texts.readdressFailed },
      onSuccess: (activation, variables) => {
        // The row says at once that it has an address; the address itself stays out of the list, as after switching on.
        const { url: _address, ...entry } = activation;
        queryClient.setQueryData(
          workflowQueries.channels(space.id, variables.params.path.workflowId).queryKey,
          (list) =>
            list === undefined
              ? list
              : { ...list, items: list.items.map((item) => (item.id === entry.id ? entry : item)) },
        );
      },
      onSettled: (_, __, variables) => changed(variables.params.path.workflowId, variables.params.path.conversationId),
    },
  );

  return {
    activate: async (target, conversationId, channelName) => {
      const confirm = texts.confirm;
      const description = [
        confirm.text({ bot: memberLabel({ name: target.botName }, messages.members.deletedAccount) }),
      ];
      if (target.hosts.length > 0) {
        description.push(confirm.calls({ hosts: formatList(locale, target.hosts) }));
        if (target.sendsMessageText) {
          description.push(confirm.messageText);
        }
      }
      const confirmed = await alert({
        title: confirm.title({ channel: channelName }),
        description: description.join(" "),
        confirm: confirm.confirm,
      });
      if (confirmed) {
        activation.mutate(
          { params: { path: { spaceId: space.id, workflowId: target.workflowId, conversationId } } },
          {
            onSuccess: (activation) => {
              // Made a draft meanwhile, or not running there: the channel's answer says what holds.
              const listed = activation.inactiveReason === null ? target.listed : null;
              const channel = workflowQueries.inChannel(space.id, conversationId).queryKey;
              // The channel's dialog lists it at once, at the end; the reload right after brings the server's order and
              // whether it can start. Writing the entry counts as fresh, so the reload comes after it.
              queryClient.setQueryData(channel, (list) =>
                list === undefined || listed === null || list.items.some((entry) => entry.id === listed.id)
                  ? list
                  : { items: [...list.items, listed] },
              );
              void queryClient.invalidateQueries({ queryKey: channel, exact: true });
              toast.success(texts.activated({ name: channelName }), { testId: "toast-workflow-activated" });
              if (activation.url !== undefined) {
                onAddress?.({
                  url: activation.url,
                  workflowId: target.workflowId,
                  conversationId,
                  channelName,
                  trigger: target.trigger,
                });
              }
            },
          },
        );
      }
    },
    deactivate: (workflowId, conversationId) =>
      deactivation.mutate({ params: { path: { spaceId: space.id, workflowId, conversationId } } }),
    readdress: async (target, conversationId, channelName, first) => {
      const confirm = texts.readdressConfirm;
      const confirmed = await alert({
        title: confirm.title({ channel: channelName }),
        description: first ? confirm.textFirst : confirm.text,
        confirm: confirm.confirm,
        // Replacing an address stops every service that calls the old one; giving the first one stops nothing.
        tone: first ? "default" : "danger",
      });
      if (confirmed) {
        readdressing.mutate(
          { params: { path: { spaceId: space.id, workflowId: target.workflowId, conversationId } } },
          {
            onSuccess: (activation) => {
              if (activation.url !== undefined) {
                onAddress?.({
                  url: activation.url,
                  workflowId: target.workflowId,
                  conversationId,
                  channelName,
                  trigger: target.trigger,
                });
              }
            },
          },
        );
      }
    },
    busy: activation.isPending || deactivation.isPending || readdressing.isPending,
    issuing: activation.isPending || readdressing.isPending,
  };
}
