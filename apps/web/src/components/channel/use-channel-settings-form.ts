import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { type FormDialogGuard, useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import {
  type ChannelLocks,
  carriedDraft,
  channelDraft,
  channelLocks,
  channelNameProblem,
  channelRights,
  channelUpdate,
  descriptionProblem,
  isEditable,
  storedPosting,
  topicProblem,
  withChannelField,
} from "@/lib/channels";
import { adoptConversation, reloadConversation } from "@/lib/queries/sync";
import { changedFields, hasChanges } from "@/lib/record-form";
import { trimSpace } from "@/lib/text";
import { useMessages } from "@/messages";
import type { ChannelDraft, Conversation, Space } from "@/types";

const FIELDS = ["name", "topic", "description"] as const;

export type ChannelTextField = (typeof FIELDS)[number];

interface ChannelSettingsForm {
  form: RecordForm<Conversation, ChannelDraft>;
  setField: <K extends keyof ChannelDraft>(field: K, value: ChannelDraft[K]) => void;
  locks: ChannelLocks;
  // Nothing can be changed: the form only shows the channel.
  readOnly: boolean;
  submit: (event: FormEvent) => void;
  busy: boolean;
  // `taken`: the server reports the name as taken (`channel_name_taken`).
  nameError: FieldErrorCode | "taken" | null;
  topicError: FieldErrorCode | null;
  descriptionError: FieldErrorCode | null;
  // An error that is not attached to any of the fields; otherwise null.
  error: unknown;
  // The first field the last attempt to save refused, until somebody has led to it; it can be on a tab that is not shown.
  // `form`: the attempt failed for another reason.
  refused: ChannelTextField | "form" | null;
  clearRefused: () => void;
}

// What has to work before the form is saved. As long as there is something to do (`dirty`) it is enough on its own,
// without a change in the form.
interface FirstStep extends FormDialogGuard {
  run: () => Promise<boolean>;
}

// A channel's details and properties as one form with If-Match: draft and ETag come from the same response. Only what
// the person may change and what the server accepts in this combination can be operated. `alongside` is what else the
// tab holds (its retention, sharing the channel): closing it asks or waits for that too, and saving leaves it open, as
// it does while another tab holds something.
// Closing asks and waits for `first` as well, but once that is done nothing of it keeps the dialog open.
export function useChannelSettingsForm(
  space: Space,
  conversation: Conversation,
  alongside: FormDialogGuard,
  first: FirstStep,
): ChannelSettingsForm {
  const texts = useMessages().channel.settings;
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const form = useRecordForm(conversation, channelDraft);
  // Errors at the fields appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [refused, setRefused] = useState<ChannelTextField | "form" | null>(null);
  const spaceId = space.id;
  const conversationId = conversation.id;

  // As it is once `first` or saving is done: meanwhile the person can go on beside the form, and what they save there
  // gives the channel a new ETag.
  const latest = useRef({ alongside, etag: form.etag });
  useLayoutEffect(() => {
    latest.current = { alongside, etag: form.etag };
  });
  // Everything here is saved. true: the dialog stays open for what else it holds.
  const stays = (): boolean => {
    if (latest.current.alongside.dirty || latest.current.alongside.busy || isHeldBeside()) {
      setChecked(false);
      return true;
    }
    closeDialog();
    return false;
  };

  const mutation = $api.useMutation("patch", "/api/v1/spaces/{spaceId}/conversations/{conversationId}", {
    onSuccess: (saved, { body }) => {
      adoptConversation(queryClient, spaceId, saved);
      if (stays()) {
        form.adopt(saved);
        mutation.reset();
      }
      if (!storedPosting(body, saved)) {
        // A pod of the previous release, during an update: it saves only what it knows.
        toast.error(texts.postingNotSaved, { testId: "toast-channel-posting-not-saved" });
        return;
      }
      toast.success(texts.saved, { testId: "toast-channel-saved" });
    },
    onError: async (error) => {
      setRefused(
        FIELDS.find((field) => fieldErrorCode(error, field) !== null) ??
          (hasErrorCode(error, "channel_name_taken") ? "name" : "form"),
      );
      // The server's state is fetched and the inputs stay: on a conflict the form lets the person choose, otherwise it
      // shows what can now be operated.
      const reloaded = reloadConversation(queryClient, spaceId, conversationId).catch(() => null);
      if (hasErrorCode(error, "precondition_failed")) {
        await reloaded;
      }
    },
  });

  const base = channelDraft(conversation);
  const rights = channelRights(space, conversation);
  // The draft contains only what can be operated on the server's state: whatever is now locked there (an event, a state
  // reloaded after a conflict, a lost permission) is dropped instead of being sent. As long as the person has not
  // decided on a newer state, their draft stays as they wrote it.
  const carried = carriedDraft(rights, base, form.changes);
  if (form.etag === conversation.etag && hasChanges(changedFields(carried, form.draft))) {
    form.change(() => carried);
  }
  const locks = channelLocks(rights, base, form.draft);
  const busy = mutation.isPending || mutation.isSuccess || confirming;
  const isHeldBeside = useFormDialogGuard({
    dirty: form.dirty || alongside.dirty || first.dirty,
    busy: busy || alongside.busy || first.busy,
  });

  // Only what the person changed is validated: a value that is already saved does not hold up saving.
  const { changes } = form;
  const local = {
    name: changes.name === undefined ? null : channelNameProblem(trimSpace(changes.name)),
    topic: changes.topic === undefined ? null : topicProblem(trimSpace(changes.topic)),
    description: changes.description === undefined ? null : descriptionProblem(changes.description),
  };
  const server = {
    name: hasErrorCode(mutation.error, "channel_name_taken")
      ? ("taken" as const)
      : fieldErrorCode(mutation.error, "name"),
    topic: fieldErrorCode(mutation.error, "topic"),
    description: fieldErrorCode(mutation.error, "description"),
  };
  const atField = server.name !== null || server.topic !== null || server.description !== null;
  const fieldOnly = atField && !hasOtherFieldErrors(mutation.error, [...FIELDS]);
  // The form itself shows the conflict as soon as the newer state is loaded.
  const conflictShown = hasErrorCode(mutation.error, "precondition_failed") && form.outdated;

  // Whoever keeps working or resolves the conflict has seen the message about the last attempt.
  const clearError = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };

  const confirmed = async (update: ReturnType<typeof channelUpdate>): Promise<boolean> => {
    if (update.main === true) {
      const { title, text, confirm } = texts.confirmMain;
      if (!(await alert({ title: title({ name: conversation.name }), description: text, confirm }))) {
        return false;
      }
    }
    if (update.private === true) {
      const { title, text, confirm } = texts.confirmPrivate;
      return alert({ title: title({ name: conversation.name }), description: text, confirm, tone: "danger" });
    }
    return true;
  };

  return {
    form: {
      ...form,
      discard: () => {
        clearError();
        setChecked(false);
        form.discard();
      },
      rebase: () => {
        clearError();
        form.rebase();
      },
    },
    setField: (field, value) => {
      clearError();
      form.change((draft) => withChannelField(draft, field, value));
    },
    locks,
    readOnly: !isEditable(locks),
    submit: async (event) => {
      event.preventDefault();
      if (busy || first.busy || form.outdated || (!form.dirty && !first.dirty)) {
        return;
      }
      setChecked(true);
      const wrong = FIELDS.find((field) => local[field] !== null) ?? null;
      setRefused(wrong);
      if (wrong !== null) {
        return;
      }
      const update = channelUpdate(changes);
      setConfirming(true);
      const go = (await confirmed(update)) && (!first.dirty || (await first.run()));
      setConfirming(false);
      if (go && !form.dirty) {
        stays();
        toast.success(texts.saved, { testId: "toast-channel-saved" });
      } else if (go) {
        mutation.mutate({
          params: { path: { spaceId, conversationId }, header: { "If-Match": latest.current.etag } },
          body: update,
        });
      }
    },
    busy,
    nameError: checked ? (local.name ?? server.name) : null,
    topicError: checked ? (local.topic ?? server.topic) : null,
    descriptionError: checked ? (local.description ?? server.description) : null,
    error: mutation.isError && !fieldOnly && !conflictShown ? mutation.error : null,
    refused,
    clearRefused: () => setRefused(null),
  };
}
