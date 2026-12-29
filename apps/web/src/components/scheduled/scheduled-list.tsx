import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { LoadingLines } from "@/components/layout/loading-lines";
import { canMentionChannel } from "@/lib/permissions";
import { conversationQueries } from "@/lib/queries/conversations";
import { scheduledQueries } from "@/lib/queries/scheduled";
import { useMessages } from "@/messages";
import type { ScheduledMessage, Space } from "@/types";
import { RescheduleForm } from "./reschedule-form";
import { ScheduledEditForm } from "./scheduled-edit-form";
import { ScheduledRow } from "./scheduled-row";
import { useScheduledActions } from "./use-scheduled-actions";

// The dialog open on a message, with the state the message had when it opened. It stays after closing until the next
// one opens: the dialog needs it while it closes.
interface OpenDialog {
  kind: "text" | "time";
  opened: ScheduledMessage;
  open: boolean;
}

// The person's scheduled messages in the Space, the next one due first, with editing, a new time, sending now and
// deleting. The list holds all of them; it changes with every event about them.
export function ScheduledList({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.scheduled;
  const query = useQuery(scheduledQueries.list(space.id));
  // Read only: the sidebar holds the list of the person's conversations; here it names the targets.
  const { data: conversations } = useQuery({ ...conversationQueries.list(space.id), enabled: false });
  const actions = useScheduledActions(space);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const region = useRef<HTMLDivElement>(null);

  if (query.isPending) {
    return <LoadingLines label={messages.loading} testId="scheduled-pending" />;
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const items = query.data.items;
  const conversationOf = (id: string) => conversations?.items.find((entry) => entry.id === id);
  const current = dialog === null ? null : (items.find((entry) => entry.id === dialog.opened.id) ?? null);
  const target = dialog === null ? undefined : conversationOf(dialog.opened.conversationId);
  // Whether the person may address everyone there; where the conversation is unknown, the server decides.
  const broadcast = target === undefined || canMentionChannel(space, target.kind);
  const close = (open: boolean) => {
    if (!open) {
      setDialog((shown) => (shown === null ? null : { ...shown, open: false }));
    }
  };
  // If the message has left the list in the meantime, focus goes back into the list.
  const fallbackFocus = () => region.current;
  const now = new Date();

  return (
    <div ref={region} tabIndex={-1} className="flex flex-col gap-4">
      {query.isError && <ErrorNote error={query.error} testId="scheduled-error" />}
      {items.length === 0 ? (
        <div className="flex flex-col gap-1" data-testid="scheduled-empty">
          <p className="text-heading">{texts.empty.title}</p>
          <p className="text-muted">{texts.empty.text}</p>
        </div>
      ) : (
        <ul
          className="flex flex-col divide-y divide-border rounded-surface border border-border"
          aria-busy={actions.busy}
          data-testid="scheduled-list"
          data-count={items.length}
        >
          {items.map((message) => (
            <ScheduledRow
              key={message.id}
              space={space}
              message={message}
              conversation={conversationOf(message.conversationId)}
              now={now}
              busy={actions.busy}
              onEdit={() => setDialog({ kind: "text", opened: message, open: true })}
              onReschedule={() => setDialog({ kind: "time", opened: message, open: true })}
              onSendNow={() => actions.sendNow(message)}
              onDelete={() => actions.remove(message)}
            />
          ))}
        </ul>
      )}
      <FormDialog
        open={dialog?.kind === "text" && dialog.open}
        onOpenChange={close}
        title={texts.editDialog.title}
        description={texts.editDialog.description}
        size="xl"
        testId="scheduled-edit-dialog"
        fallbackFocus={fallbackFocus}
      >
        {dialog !== null && (
          <ScheduledEditForm space={space} current={current} opened={dialog.opened} broadcast={broadcast} />
        )}
      </FormDialog>
      <FormDialog
        open={dialog?.kind === "time" && dialog.open}
        onOpenChange={close}
        title={texts.rescheduleDialog.title}
        description={texts.rescheduleDialog.description}
        size="md"
        testId="reschedule-dialog"
        fallbackFocus={fallbackFocus}
      >
        {dialog !== null && <RescheduleForm space={space} current={current} opened={dialog.opened} />}
      </FormDialog>
    </div>
  );
}
