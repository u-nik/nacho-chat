import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import {
  type FormDialogGuard,
  useFormDialogGuard,
  useFormDialogUnsaved,
  useMayLeaveFormDialog,
} from "@/components/form/form-dialog-context";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button, buttonVariants } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { formatList } from "@/lib/format";
import { canPost } from "@/lib/posting";
import { workflowQueries } from "@/lib/queries/workflows";
import {
  channelEntry,
  channelWorkflowRights,
  hasMessage,
  hostsCalled,
  labelFor,
  sendsMessageText,
  triggerDetail,
} from "@/lib/workflows";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { useActivationActions } from "./use-activation-actions";
import { type ShownAddress, WorkflowAddress } from "./workflow-address";
import { WorkflowEmoji } from "./workflow-emoji";

interface ChannelWorkflowsProps {
  space: Space;
  conversation: Conversation;
}

// What the list and the address report to the dialog: closing asks first while an address is neither copied nor
// confirmed.
function AddressGuard(guard: FormDialogGuard) {
  useFormDialogGuard(guard);
  return null;
}

// The tab "Workflows" of a channel's dialog: what is switched on there, with what starts each one, for everybody in
// the channel except guests. Whoever manages workflows also switches them on and off here and follows a link to the editor.
// Switching on one that starts from a webhook shows its address once, in place of the list; "Done" brings the list back
// with the focus on that workflow's "Edit", or on "Close" without one.
export function ChannelWorkflows({ space, conversation }: ChannelWorkflowsProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.workflows.channelDialog;
  const rights = channelWorkflowRights(space, conversation);
  // Where only certain people may post, only they have the composer from which one starts.
  const posting = canPost(conversation);
  const query = useQuery(workflowQueries.inChannel(space.id, conversation.id));
  // What could be switched on here: the Space's published workflows, for whoever may do it.
  const all = useInfiniteQuery({ ...workflowQueries.list(space.id), enabled: rights.activate, refetchOnMount: true });
  const [address, setAddress] = useState<ShownAddress | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const actions = useActivationActions(space, (shown) => {
    setConfirmed(false);
    setAddress(shown);
  });
  const [choice, setChoice] = useState("");
  const selectId = useId();
  const unsaved = useFormDialogUnsaved();
  const mayLeave = useMayLeaveFormDialog();
  const navigate = useNavigate();
  const channelName = conversation.name ?? "";
  const guard = <AddressGuard dirty={address !== null && !confirmed} busy={actions.busy} />;
  const editLinks = useRef(new Map<string, HTMLAnchorElement>());
  const close = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<string | null>(null);
  useEffect(() => {
    if (address === null && returnFocus.current !== null) {
      (editLinks.current.get(returnFocus.current) ?? close.current)?.focus();
      returnFocus.current = null;
    }
  }, [address]);

  if (address !== null) {
    return (
      <>
        {guard}
        <WorkflowAddress
          address={address}
          memberId={space.membership.memberId}
          unconfirmed={!confirmed}
          onCopied={() => setConfirmed(true)}
          onDone={() => {
            returnFocus.current = address.workflowId;
            setConfirmed(true);
            setAddress(null);
          }}
        />
      </>
    );
  }

  if (query.isPending) {
    return (
      <p role="status" className="text-muted" data-testid="channel-workflows-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const workflows = query.data.items;
  const active = new Set(workflows.map((workflow) => workflow.id));
  const offered = (all.data?.pages.flatMap((page) => page.items) ?? []).filter(
    (workflow) => workflow.state === "published" && !active.has(workflow.id),
  );
  const selected = offered.find((workflow) => workflow.id === choice);

  return (
    <div className="flex flex-1 flex-col gap-4" data-testid="channel-workflows">
      {guard}
      {query.isError && <ErrorNote error={query.error} testId="channel-workflows-error" />}
      {workflows.length === 0 ? (
        <p
          className="rounded-surface border border-border p-6 text-center text-muted"
          data-testid="channel-workflows-empty"
        >
          {texts.empty}
        </p>
      ) : (
        <ul
          aria-label={texts.list}
          aria-busy={actions.busy}
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          data-testid="channel-workflow-list"
        >
          {workflows.map((workflow) => (
            <li
              key={workflow.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3"
              data-testid="channel-workflow"
              data-workflow-id={workflow.id}
              data-name={workflow.name}
              data-startable={workflow.startable}
            >
              <WorkflowEmoji emoji={workflow.emoji} />
              <div className="flex min-w-40 flex-1 flex-col gap-1">
                <p className="truncate text-label">{workflow.name}</p>
                {workflow.description !== "" && (
                  <p className="text-caption text-muted" data-testid="channel-workflow-description">
                    {workflow.description}
                  </p>
                )}
                <p className="text-caption text-muted" data-testid="channel-workflow-trigger">
                  {workflow.trigger.kind === "manual"
                    ? [
                        labelFor(messages.workflows.trigger, "manual"),
                        !workflow.startable ? texts.notStartable : posting ? texts.startable : texts.startableByPosters,
                      ].join(" · ")
                    : (triggerDetail(workflow.trigger, messages.workflows.triggerDetail) ??
                      labelFor(messages.workflows.trigger, workflow.trigger.kind) ??
                      messages.workflows.triggerUnknown)}
                </p>
                {hasMessage(workflow.trigger.kind) && (
                  <p className="text-caption text-muted" data-testid="channel-workflow-reads-messages">
                    {messages.workflows.readsMessages}
                  </p>
                )}
                {/* A pod of the previous release names no hosts: its workflows call nobody. */}
                {workflow.hosts != null && workflow.hosts.length > 0 && (
                  <p className="text-caption text-muted" data-testid="channel-workflow-calls">
                    {[
                      texts.calls({ hosts: formatList(locale, workflow.hosts) }),
                      ...(workflow.sendsMessageText ? [texts.messageText] : []),
                    ].join(" · ")}
                  </p>
                )}
              </div>
              {rights.manage && (
                <div className="flex gap-2">
                  <Link
                    to="/s/$slug/workflows/$workflowId"
                    params={{ slug: space.slug, workflowId: workflow.id }}
                    aria-label={texts.editLabel({ name: workflow.name })}
                    onClick={(event) => {
                      // The editor takes the place of the page, and what is not saved on another tab would go with it.
                      if (!unsaved || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
                        return;
                      }
                      event.preventDefault();
                      void mayLeave().then((leaves) => {
                        if (leaves) {
                          void navigate({
                            to: "/s/$slug/workflows/$workflowId",
                            params: { slug: space.slug, workflowId: workflow.id },
                          });
                        }
                      });
                    }}
                    ref={(element) => {
                      if (element === null) {
                        editLinks.current.delete(workflow.id);
                      } else {
                        editLinks.current.set(workflow.id, element);
                      }
                    }}
                    className={buttonVariants({ variant: "secondary", size: "sm" })}
                    data-testid="channel-workflow-edit"
                  >
                    {texts.edit}
                  </Link>
                  <Button
                    variant="dangerGhost"
                    size="sm"
                    disabled={actions.busy}
                    aria-label={texts.deactivateLabel({ name: workflow.name })}
                    onClick={() => actions.deactivate(workflow.id, conversation.id)}
                    data-testid="channel-workflow-deactivate"
                  >
                    {texts.deactivate}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {rights.manage && conversation.archivedAt !== null && (
        <p className="text-caption text-muted" data-testid="channel-workflows-archived">
          {texts.archived}
        </p>
      )}
      {rights.manage && conversation.archivedAt === null && !posting && (
        <p className="text-caption text-muted" data-testid="channel-workflows-no-post">
          {texts.noPost}
        </p>
      )}
      {rights.activate &&
        (all.isError ? (
          <ErrorNote error={all.error} testId="channel-workflows-all-error" />
        ) : all.isPending ? null : offered.length === 0 ? (
          <p className="text-caption text-muted" data-testid="channel-workflows-none-left">
            {texts.noneLeft}
          </p>
        ) : (
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex min-w-48 flex-1 flex-col gap-2">
              <Label htmlFor={selectId}>{texts.activateLabel}</Label>
              <NativeSelect
                id={selectId}
                value={selected === undefined ? "" : choice}
                onChange={(event) => setChoice(event.target.value)}
                data-testid="channel-workflow-choice"
              >
                <option value="">{texts.choose}</option>
                {offered.map((workflow) => (
                  <option key={workflow.id} value={workflow.id}>
                    {workflow.emoji === "" ? workflow.name : `${workflow.emoji} ${workflow.name}`}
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
                      workflowId: selected.id,
                      botName: selected.bot.name,
                      hosts: hostsCalled(selected.steps),
                      sendsMessageText: sendsMessageText(selected.steps),
                      listed: channelEntry(selected),
                      trigger: selected.trigger,
                    },
                    conversation.id,
                    channelName,
                  );
                }
              }}
              data-testid="channel-workflow-activate"
            >
              {texts.activate}
            </Button>
          </div>
        ))}
      <DialogFooter>
        <DialogClose asChild>
          <Button ref={close} variant="secondary" disabled={actions.busy}>
            {messages.common.close}
          </Button>
        </DialogClose>
      </DialogFooter>
    </div>
  );
}
