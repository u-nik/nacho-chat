import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useMemo, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { bodyProblem, remainingNearLimit } from "@/lib/composer";
import type { EmojiPicture } from "@/lib/custom-emoji";
import { codeReader } from "@/lib/markdown-syntax";
import type { FieldMentions, MentionRange } from "@/lib/mentions";
import { editEmoji, editedBody, editedMentions, type MessageEdit, startedEdit } from "@/lib/message-edit";
import { cachedChannelName } from "@/lib/queries/conversations";
import { customEmojiQueries } from "@/lib/queries/custom-emoji";
import { scheduledQueries } from "@/lib/queries/scheduled";
import { withScheduled } from "@/lib/scheduling";
import { hasFormulas } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { ScheduledMessage, Space } from "@/types";
import { SCHEDULED_MESSAGE_PATH } from "./use-scheduled-actions";

const FIELDS = ["body"];

interface TextDraft extends Record<string, unknown> {
  text: string;
}

interface ScheduledEditForm {
  form: RecordForm<ScheduledMessage, TextDraft>;
  // Where the field names people and channels.
  mentions: FieldMentions;
  // The emoji the names in it stand for.
  emoji: readonly EmojiPicture[];
  // `caret` is where the caret is after the change: the names in the field keep their IDs while the text around them
  // changes. The rich-text field reports where its names are (`ranges`): it knows whom each means.
  setText: (text: string, caret: number | null, ranges?: readonly MentionRange[]) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  conflict: boolean;
  // Characters left once the limit is in sight; negative: too long.
  remaining: number | null;
  textError: FieldErrorCode | null;
  // An error that is not attached to the field; otherwise null.
  error: unknown;
}

// The text of a scheduled message, edited like a sent one: the field holds names, the IDs behind them are saved. With
// If-Match: text and ETag come from the same state. The files stay as they are. `broadcast`: the person may use
// `@channel` and `@here` in the conversation.
export function useScheduledEditForm(
  space: Space,
  record: ScheduledMessage,
  gone: boolean,
  broadcast: boolean,
): ScheduledEditForm {
  const texts = useMessages().scheduled;
  const queryClient = useQueryClient();
  const codeOf = codeReader(hasFormulas(space));
  const closeDialog = useCloseFormDialog();
  const customEmoji = useQuery(customEmojiQueries.list(space.id)).data?.items;
  // Reading the names back into a text parses it; this happens once per state of the message, not per keystroke.
  const [decoded] = useState(() => new WeakMap<ScheduledMessage, MessageEdit>());
  const decode = (message: ScheduledMessage): MessageEdit => {
    const known = decoded.get(message);
    if (known !== undefined) {
      return known;
    }
    const edit = startedEdit(message, (id) => cachedChannelName(queryClient, space.id, id), codeOf, customEmoji);
    decoded.set(message, edit);
    return edit;
  };
  const form = useRecordForm(record, (message): TextDraft => ({ text: decode(message).text }));
  // Where the field names people and channels, followed through every change of the text.
  const [mentions, setMentions] = useState(() => decode(record).mentions);
  // The emoji of the Space the field shows by name, as when it started.
  const [emoji, setEmoji] = useState(() => decode(record).emoji);
  const [checked, setChecked] = useState(false);
  const listKey = scheduledQueries.list(space.id).queryKey;
  const { text } = form.draft;
  const body = useMemo(
    () => editedBody({ messageId: record.id, text, mentions, emoji }, broadcast, codeOf, customEmoji),
    [record.id, text, mentions, emoji, broadcast, codeOf, customEmoji],
  );

  const shownEmoji = useMemo(() => editEmoji(emoji, customEmoji), [emoji, customEmoji]);

  const mutation = $api.useMutation("patch", SCHEDULED_MESSAGE_PATH, {
    onSuccess: (saved) => {
      queryClient.setQueryData(listKey, (list) => withScheduled(list, saved));
      toast.success(texts.editDialog.saved, { testId: "toast-scheduled-saved" });
      closeDialog();
    },
    // On a conflict the reloaded state lets the form offer the choice; the rows wait for the reload either way.
    onSettled: () => queryClient.invalidateQueries({ queryKey: listKey, exact: true }),
  });

  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: form.dirty && !gone, busy });
  const local = bodyProblem(body, record.attachments.length > 0);
  const server = fieldErrorCode(mutation.error, "body");
  const fieldOnly = server !== null && !hasOtherFieldErrors(mutation.error, FIELDS);
  const conflict = form.outdated && !gone;
  // The form itself shows the conflict as soon as the newer state is loaded.
  const conflictShown = hasErrorCode(mutation.error, "precondition_failed") && conflict;

  const clearError = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };

  return {
    form: {
      ...form,
      discard: () => {
        clearError();
        setChecked(false);
        form.discard();
        setMentions(decode(record).mentions);
        setEmoji(decode(record).emoji);
      },
      rebase: () => {
        clearError();
        form.rebase();
      },
    },
    mentions,
    emoji: shownEmoji,
    setText: (next, caret, ranges) => {
      clearError();
      setMentions((current) => editedMentions(current, text, next, caret, ranges));
      form.setField("text", next);
    },
    submit: (event) => {
      event.preventDefault();
      if (busy || gone || form.outdated) {
        return;
      }
      setChecked(true);
      if (local !== null) {
        return;
      }
      // The same text is not a change.
      if (body === record.body) {
        closeDialog();
        return;
      }
      mutation.mutate({
        params: {
          path: { spaceId: space.id, scheduledMessageId: record.id },
          header: { "If-Match": form.etag },
        },
        body: { body },
      });
    },
    busy,
    conflict,
    remaining: remainingNearLimit(body),
    textError: checked ? (local ?? server) : null,
    error: mutation.isError && !fieldOnly && !conflictShown ? mutation.error : null,
  };
}
