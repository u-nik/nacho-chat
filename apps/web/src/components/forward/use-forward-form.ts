import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { type CommandAttempt, nextAttempt } from "@/lib/command-attempt";
import { bodyProblem, remainingNearLimit } from "@/lib/composer";
import { isChannel } from "@/lib/conversations";
import type { EmojiPicture } from "@/lib/custom-emoji";
import { codeReader } from "@/lib/markdown-syntax";
import { copiedMentions, type MentionPick, type MentionRange, NO_MENTIONS, type Trigger } from "@/lib/mentions";
import { editedBody, type MessageEdit, pickedEdit, typedEdit } from "@/lib/message-edit";
import { canMentionChannel } from "@/lib/permissions";
import { customEmojiQueries } from "@/lib/queries/custom-emoji";
import { applyMessage } from "@/lib/queries/sync";
import { hasFormulas } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Conversation, Message, Space } from "@/types";

export interface ForwardFormState {
  // The comment as it is in its field, with the names in it (message-edit.ts); it stays while the target changes.
  comment: MessageEdit;
  // The emoji the names in it stand for, and whether `@channel` and `@here` mean everyone in the target.
  emoji: readonly EmojiPicture[];
  broadcast: boolean;
  // `caret` is where the caret is after the change; the rich-text field reports where its names are instead.
  setComment: (text: string, caret: number | null, ranges?: readonly MentionRange[]) => void;
  insert: (range: Pick<Trigger, "start" | "end">, inserted: string, pick: MentionPick | null) => void;
  copy: (start: number, end: number) => void;
  // Characters left once the limit is in sight; negative: too long.
  remaining: number | null;
  canSend: boolean;
  send: () => void;
  busy: boolean;
  error: unknown;
}

const NO_EMOJI: EmojiPicture[] = [];

// The comment on a message that is forwarded, and sending both to the target.
export function useForwardForm(space: Space, message: Message, target: Conversation | null): ForwardFormState {
  const texts = useMessages().forward;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const nameOf = useConversationName(space);
  const closeDialog = useCloseFormDialog();
  const customEmoji = useQuery(customEmojiQueries.list(space.id)).data?.items ?? NO_EMOJI;
  const [comment, setComment] = useState<MessageEdit>({
    messageId: message.id,
    text: "",
    mentions: NO_MENTIONS,
    emoji: [],
  });
  const attempt = useRef<CommandAttempt | null>(null);
  const broadcast = target !== null && canMentionChannel(space, target.kind);
  const codeOf = codeReader(hasFormulas(space));
  const body = useMemo(
    () => editedBody(comment, broadcast, codeOf, customEmoji),
    [comment, broadcast, codeOf, customEmoji],
  );

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/messages", {
    onSuccess: (sent, variables) => {
      applyMessage(queryClient, variables.params.path.spaceId, sent, true);
      closeDialog();
      if (sent.forwarded == null) {
        // A pod of the previous release, during an update: it knows only the comment.
        toast.error(texts.onlyComment, { testId: "toast-forward-only-comment" });
        return;
      }
      const name = target === null ? "" : nameOf(target);
      toast.success(texts.sent({ name: target !== null && isChannel(target) ? `#${name}` : name }), {
        testId: "toast-forwarded",
        action: {
          label: texts.show,
          onClick: () =>
            void navigate({
              to: "/s/$slug/c/$conversationId/m/$messageId",
              params: { slug: space.slug, conversationId: sent.conversationId, messageId: sent.id },
            }),
        },
      });
    },
  });
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: comment.text.trim() !== "", busy });
  const canSend = target !== null && !busy && bodyProblem(body, true) === null;

  const change = (next: (current: MessageEdit) => MessageEdit | null) => {
    if (mutation.isError) {
      mutation.reset();
    }
    setComment((current) => next(current) ?? current);
  };

  return {
    comment,
    emoji: customEmoji,
    broadcast,
    setComment: (text, caret, ranges) => change((current) => typedEdit(current, message.id, text, caret, ranges)),
    insert: (range, inserted, pick) => change((current) => pickedEdit(current, message.id, range, inserted, pick)),
    copy: (start, end) =>
      setComment((current) => ({ ...current, mentions: copiedMentions(current.mentions, start, end) })),
    remaining: remainingNearLimit(body),
    canSend,
    send: () => {
      if (target === null || !canSend) {
        return;
      }
      // The same comment to the same target after a failure is the same message: the first attempt may have arrived.
      attempt.current = nextAttempt(attempt.current, `${target.id} ${body}`, () => crypto.randomUUID());
      mutation.mutate({
        params: { path: { spaceId: space.id, conversationId: target.id } },
        body: { clientId: attempt.current.clientId, body, forward: { messageId: message.id } },
      });
    },
    busy,
    error: mutation.error,
  };
}
