import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { LIMITS } from "@/constants/limits";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { memberLabel } from "@/lib/members";
import { conversationQueries } from "@/lib/queries/conversations";
import { workflowKeys, workflowQueries } from "@/lib/queries/workflows";
import { useMessages } from "@/messages";
import type { ChannelWorkflow, Space } from "@/types";

interface ActivationTarget {
  workflowId: string;
  // The bot that joins the channel, by name: the confirmation names it.
  botName: string;
  // The hosts its web request steps call and whether they send the text of messages: the confirmation says so.
  hosts: readonly string[];
  sendsMessageText: boolean;
  // How the channel's list shows it once it is switched on there; none for a draft, which that list leaves out.
  listed: ChannelWorkflow | null;
}

interface ActivationActions {
  // Asks first: the workflow's bot joins the channel.
  activate: (target: ActivationTarget, conversationId: string, channelName: string) => void;
  deactivate: (workflowId: string, conversationId: string) => void;
  busy: boolean;
}

// Switching a workflow on and off in a channel, from its editor or from the channel's dialog. Afterwards the lists that
// show it reload: the workflow's channels, the channel's workflows, the workflow with its count, the channel's members.
export function useActivationActions(space: Space): ActivationActions {
  const messages = useMessages();
  const texts = messages.workflows.channels;
  const queryClient = useQueryClient();
  const changed = (workflowId: string, conversationId: string) => {
    void queryClient.invalidateQueries({ queryKey: workflowQueries.channels(space.id, workflowId).queryKey });
    void queryClient.invalidateQueries({ queryKey: workflowQueries.inChannel(space.id, conversationId).queryKey });
    void queryClient.invalidateQueries({ queryKey: workflowQueries.detail(space.id, workflowId).queryKey });
    void queryClient.invalidateQueries({ queryKey: workflowKeys.ofSpace(space.id) });
  };
  const errorTexts = { limit_reached: texts.limitReached(LIMITS.channelsPerWorkflow, LIMITS.workflowsPerChannel) };

  const activation = $api.useMutation(
    "put",
    "/api/v1/spaces/{spaceId}/workflows/{workflowId}/channels/{conversationId}",
    {
      meta: { errorToast: texts.activateFailed, errorTexts },
      onSuccess: (activation, variables) => {
        const { workflowId, conversationId } = variables.params.path;
        // The editor lists it at once, and its picker no longer offers the channel.
        queryClient.setQueryData(workflowQueries.channels(space.id, workflowId).queryKey, (list) =>
          list === undefined || list.items.some((entry) => entry.id === activation.id)
            ? list
            : { ...list, items: [...list.items, activation] },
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

  return {
    activate: async (target, conversationId, channelName) => {
      const confirm = texts.confirm;
      const description = [confirm.text(memberLabel({ name: target.botName }, messages.members.deletedAccount))];
      if (target.hosts.length > 0) {
        description.push(confirm.calls(target.hosts));
        if (target.sendsMessageText) {
          description.push(confirm.messageText);
        }
      }
      const confirmed = await alert({
        title: confirm.title(channelName),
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
              toast.success(texts.activated(channelName), { testId: "toast-workflow-activated" });
            },
          },
        );
      }
    },
    deactivate: (workflowId, conversationId) =>
      deactivation.mutate({ params: { path: { spaceId: space.id, workflowId, conversationId } } }),
    busy: activation.isPending || deactivation.isPending,
  };
}
