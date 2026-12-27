import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useUnsavedGuard } from "@/components/form/use-unsaved-guard";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { LIMITS } from "@/constants/limits";
import { formatDate } from "@/lib/format";
import { memberLabel } from "@/lib/members";
import { canPost } from "@/lib/posting";
import { conversationQueries } from "@/lib/queries/conversations";
import { workflowQueries } from "@/lib/queries/workflows";
import { activatableChannels, channelEntry, hostsCalled, reasonOf, sendsMessageText } from "@/lib/workflows";
import { useLocale, useMessages } from "@/messages";
import type { Space, Workflow } from "@/types";
import { useActivationActions } from "./use-activation-actions";
import { useChannelNames } from "./use-channel-names";
import { type ShownAddress, WorkflowAddress } from "./workflow-address";

// The channels a workflow is switched on in, each with whether it runs there and why not, and switching it on in one
// more. Those in private channels the person does not belong to are one line with their number. A workflow that starts
// from a webhook has an address in each of them: shown once, above the list, after switching it on and after "New
// address"; leaving the page asks first while it is on its way and while it is neither copied nor confirmed, and
// "Done" hands the focus to that channel's "New address".
export function WorkflowChannels({ space, workflow }: { space: Space; workflow: Workflow }) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.workflows.channels;
  const query = useQuery(workflowQueries.channels(space.id, workflow.id));
  const { data: own } = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  const [address, setAddress] = useState<ShownAddress | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const actions = useActivationActions(space, (shown) => {
    setConfirmed(false);
    setAddress(shown);
  });
  const fromWebhook = workflow.trigger.kind === "webhook";
  // Leaving while the answer is on its way would lose the address: "New address" has already replaced the old one.
  useUnsavedGuard(
    (address !== null && !confirmed) || (fromWebhook && actions.issuing),
    messages.workflows.address.leave,
  );
  // Once the notice is gone and the buttons take input again, the focus goes back to the row it was about.
  const readdressButtons = useRef(new Map<string, HTMLButtonElement>());
  const returnFocus = useRef<string | null>(null);
  useEffect(() => {
    if (address === null && returnFocus.current !== null) {
      readdressButtons.current.get(returnFocus.current)?.focus();
      returnFocus.current = null;
    }
  }, [address]);
  // Another address before this one is dismissed would replace it unseen: switching on and "New address" wait.
  const busy = actions.busy || address !== null;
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
  // Whoever may not post in a channel gets no new address for it (3.5). One the person does not belong to is not in their
  // list: there the server decides.
  const reissues = (conversationId: string) => {
    const channel = own?.items.find((entry) => entry.id === conversationId);
    return channel === undefined || canPost(channel);
  };
  const selected = offered.find((channel) => channel.id === choice);

  return (
    <div className="flex flex-col gap-4" data-testid="workflow-channels">
      {address !== null && (
        <WorkflowAddress
          address={address}
          memberId={space.membership.memberId}
          unconfirmed={!confirmed}
          onCopied={() => setConfirmed(true)}
          onDone={() => {
            returnFocus.current = address.conversationId;
            setConfirmed(true);
            setAddress(null);
          }}
        />
      )}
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
          aria-busy={busy}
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
                data-has-address={fromWebhook ? item.hasAddress : undefined}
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
                  {/* A pod of the previous release leaves `hasAddress` out: then nothing claims there is none. */}
                  {fromWebhook && item.hasAddress === false && (
                    <p className="text-caption text-muted" data-testid="workflow-channel-no-address">
                      {texts.noAddress}
                    </p>
                  )}
                </div>
                <div className="flex gap-2">
                  {fromWebhook && reissues(item.conversationId) && (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      aria-label={texts.readdressLabel(`#${name}`)}
                      ref={(element) => {
                        if (element === null) {
                          readdressButtons.current.delete(item.conversationId);
                        } else {
                          readdressButtons.current.set(item.conversationId, element);
                        }
                      }}
                      onClick={() =>
                        actions.readdress(
                          { workflowId: workflow.id, trigger: workflow.trigger },
                          item.conversationId,
                          name,
                          item.hasAddress === false,
                        )
                      }
                      data-testid="workflow-channel-readdress"
                    >
                      {texts.readdress}
                    </Button>
                  )}
                  <Button
                    variant="dangerGhost"
                    size="sm"
                    disabled={busy}
                    aria-label={messages.workflows.channelDialog.deactivateLabel(`#${name}`)}
                    onClick={() => actions.deactivate(workflow.id, item.conversationId)}
                    data-testid="workflow-channel-deactivate"
                  >
                    {texts.deactivate}
                  </Button>
                </div>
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
            disabled={selected === undefined || busy}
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
                    trigger: workflow.trigger,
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
