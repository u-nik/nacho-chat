import { useId, useState } from "react";
import { ConversationIcon } from "@/components/conversation/conversation-icon";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Notice } from "@/components/layout/notice";
import { ProfileTriggersContext } from "@/components/members/use-profile-triggers";
import { ForwardedBlock } from "@/components/message/forwarded-block";
import { useForwardOrigin } from "@/components/message/use-forward-origin";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { LIMITS } from "@/constants/limits";
import { isChannel, isOwnChat } from "@/lib/conversations";
import { blockOf, canForward, leavesPrivatePlace } from "@/lib/forwarding";
import { useMessages } from "@/messages";
import type { Conversation, Message, Space } from "@/types";
import { ForwardComment } from "./forward-comment";
import { ForwardTarget } from "./forward-target";
import { useForwardForm } from "./use-forward-form";

interface ForwardFormProps {
  space: Space;
  // The conversation the message is in.
  conversation: Conversation;
  message: Message;
}

// First where the message goes, then the comment on it: whom that can mention depends on the target.
export function ForwardForm({ space, conversation, message }: ForwardFormProps) {
  const messages = useMessages();
  const texts = messages.forward;
  const nameOf = useConversationName(space);
  const [target, setTarget] = useState<Conversation | null>(null);
  const form = useForwardForm(space, message, target);
  const origin = useForwardOrigin(space, message);
  const warningId = useId();
  const previewId = useId();
  if (target === null) {
    return <ForwardTarget space={space} onPick={setTarget} />;
  }
  const name = nameOf(target);
  // Deleted or emptied while the dialog is open.
  const gone = !canForward(message);
  // Nobody else reads the chat with oneself.
  const warned = leavesPrivatePlace(message, conversation, target, origin) && !isOwnChat(target);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        form.send();
      }}
      noValidate
      className="flex flex-col gap-4"
      data-testid="forward-form"
    >
      <div className="flex items-center gap-2" data-testid="forward-chosen" data-conversation-id={target.id}>
        <span className="text-caption text-muted">{texts.target.chosen}</span>
        <ConversationIcon kind={target.kind} className="size-4 shrink-0" />
        <span className="min-w-0 truncate text-label">{name}</span>
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          disabled={form.busy}
          aria-label={texts.target.changeFrom({ name })}
          onClick={() => setTarget(null)}
          data-testid="forward-change"
        >
          {texts.target.change}
        </Button>
      </div>
      <ForwardComment space={space} target={target} form={form} describedBy={warned ? warningId : undefined} />
      {gone ? (
        <Notice tone="warning" role="status" testId="forward-gone">
          {texts.gone}
        </Notice>
      ) : (
        <section className="flex min-w-0 flex-col gap-1" aria-labelledby={previewId} data-testid="forward-preview">
          <h3 id={previewId} className="text-caption text-muted">
            {texts.preview}
          </h3>
          <ProfileTriggersContext value={false}>
            <ForwardedBlock forwarded={blockOf(message)} space={space} brief />
          </ProfileTriggersContext>
        </section>
      )}
      {warned && !gone && (
        <div id={warningId}>
          <Notice tone="warning" testId="forward-warning">
            {isChannel(target) ? texts.warning.channel({ name }) : texts.warning.direct({ name })}
          </Notice>
        </div>
      )}
      {form.error != null && (
        <ErrorNote
          error={form.error}
          overrides={{
            limit_reached: messages.files.quota,
            storage_occupied: messages.files.occupied({ days: LIMITS.deletedFileDays }),
            not_found: texts.notFound,
          }}
          testId="forward-error"
        />
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy} data-testid="forward-cancel">
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={form.busy}
          label={texts.send}
          busyLabel={texts.sending}
          disabled={gone || !form.canSend}
          data-testid="forward-send"
        />
      </DialogFooter>
    </form>
  );
}
