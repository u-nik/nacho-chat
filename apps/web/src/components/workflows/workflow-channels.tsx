import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { LIMITS } from "@/constants/limits";
import { formatDate } from "@/lib/format";
import { memberLabel } from "@/lib/members";
import { conversationQueries } from "@/lib/queries/conversations";
import { workflowQueries } from "@/lib/queries/workflows";
import { activatableChannels, channelEntry, hostsCalled, reasonOf, sendsMessageText } from "@/lib/workflows";
import { useLocale, useMessages } from "@/messages";
import type { Space, Workflow } from "@/types";
import { useActivationActions } from "./use-activation-actions";
import { useChannelNames } from "./use-channel-names";

// The channels a workflow is switched on in, each with whether it runs there and why not, and switching it on in one
// more. Those in private channels the person does not belong to are one line with their number.
export function WorkflowChannels({ space, workflow }: { space: Space; workflow: Workflow }) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.workflows.channels;
  const query = useQuery(workflowQueries.channels(space.id, workflow.id));
  const { data: own } = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  const actions = useActivationActions(space);
  const [choice, setChoice] = useState("");
  const selectId = useId();
  const items = query.data?.items ?? [];
  const names = useChannelNames(
    space.id,
    items.map((item) => item.conversationId),
  );

  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="workflow-channels-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const hidden = query.data.hiddenCount;
  const offered = activatableChannels(own?.items ?? [], new Set(items.map((item) => item.conversationId)));
  const full = items.length + hidden >= LIMITS.channelsPerWorkflow;
  const nameOf = (conversationId: string) => names(conversationId) ?? texts.unknownChannel;
  const selected = offered.find((channel) => channel.id === choice);

  return (
    <div className="flex flex-col gap-4" data-testid="workflow-channels">
      {query.isError && <ErrorNote error={query.error} testId="workflow-channels-error" />}
      {items.length === 0 && hidden === 0 ? (
        <p
          className="rounded-surface border border-border p-6 text-center text-muted"
          data-testid="workflow-channels-empty"
        >
          {texts.empty}
        </p>
      ) : (
        <ul
          aria-label={texts.list}
          aria-busy={actions.busy}
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          data-testid="workflow-channel-list"
        >
          {items.map((item) => {
            const reason = reasonOf(item.inactiveReason);
            const name = nameOf(item.conversationId);
            return (
              <li
                key={item.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3"
                data-testid="workflow-channel"
                data-conversation-id={item.conversationId}
                data-name={names(item.conversationId) ?? undefined}
                data-active={reason === null}
              >
                <div className="flex min-w-40 flex-1 flex-col gap-1">
                  <p className="truncate text-label">#{name}</p>
                  <p className="text-caption text-muted">
                    {texts.activatedBy(
                      memberLabel(item.activatedBy, messages.members.deletedAccount),
                      formatDate(locale, item.activatedAt),
                    )}
                  </p>
                  {reason !== null && (
                    <p className="text-caption text-muted" data-testid="workflow-channel-reason" data-reason={reason}>
                      {messages.workflows.reason[reason]}
                    </p>
                  )}
                </div>
                <Button
                  variant="dangerGhost"
                  size="sm"
                  disabled={actions.busy}
                  aria-label={messages.workflows.channelDialog.deactivateLabel(`#${name}`)}
                  onClick={() => actions.deactivate(workflow.id, item.conversationId)}
                  data-testid="workflow-channel-deactivate"
                >
                  {texts.deactivate}
                </Button>
              </li>
            );
          })}
          {hidden > 0 && (
            <li
              className="px-3 py-3 text-caption text-muted"
              data-testid="workflow-channels-hidden"
              data-count={hidden}
            >
              {texts.hidden(hidden)}
            </li>
          )}
        </ul>
      )}
      {full ? (
        <p className="text-caption text-muted" data-testid="workflow-channels-full">
          {texts.full(LIMITS.channelsPerWorkflow)}
        </p>
      ) : offered.length === 0 ? (
        <p className="text-caption text-muted" data-testid="workflow-channels-none">
          {texts.none}
        </p>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex min-w-48 flex-1 flex-col gap-2 sm:max-w-sm">
            <Label htmlFor={selectId}>{texts.channel}</Label>
            <NativeSelect
              id={selectId}
              value={selected === undefined ? "" : choice}
              onChange={(event) => setChoice(event.target.value)}
              data-testid="workflow-channel-choice"
            >
              <option value="">{texts.choose}</option>
              {offered.map((channel) => (
                <option key={channel.id} value={channel.id}>
                  #{channel.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <Button
            disabled={selected === undefined || actions.busy}
            onClick={() => {
              if (selected !== undefined) {
                actions.activate(
                  {
                    workflowId: workflow.id,
                    botName: workflow.bot.name,
                    // What is saved runs, not what the form holds.
                    hosts: hostsCalled(workflow.steps),
                    sendsMessageText: sendsMessageText(workflow.steps),
                    listed: workflow.state === "published" ? channelEntry(workflow) : null,
                  },
                  selected.id,
                  selected.name ?? "",
                );
              }
            }}
            data-testid="workflow-channel-activate"
          >
            {texts.activate}
          </Button>
        </div>
      )}
    </div>
  );
}
