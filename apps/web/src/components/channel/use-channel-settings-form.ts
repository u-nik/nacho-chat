import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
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
  topicProblem,
  withChannelField,
} from "@/lib/channels";
import { adoptConversation, reloadConversation } from "@/lib/queries/sync";
import { changedFields, hasChanges } from "@/lib/record-form";
import { trimSpace } from "@/lib/text";
import { useMessages } from "@/messages";
import type { ChannelDraft, Conversation, Space } from "@/types";

const FIELDS = ["name", "topic", "description"];

interface ChannelSettingsForm {
  form: RecordForm<Conversation, ChannelDraft>;
  setField: <K extends keyof ChannelDraft>(field: K, value: ChannelDraft[K]) => void;
  locks: ChannelLocks;
  // Nichts lässt sich ändern: Das Formular zeigt den Channel nur.
  readOnly: boolean;
  submit: (event: FormEvent) => void;
  busy: boolean;
  // `taken`: Der Server meldet den Namen als vergeben (`channel_name_taken`).
  nameError: FieldErrorCode | "taken" | null;
  topicError: FieldErrorCode | null;
  descriptionError: FieldErrorCode | null;
  // Ein Fehler, der an keinem der Felder hängt; sonst null.
  error: unknown;
}

// Angaben und Eigenschaften eines Channels als ein Formular mit If-Match: Entwurf und ETag stammen aus derselben Antwort. Bedienbar ist nur, was die Person darf und der Server in dieser Verbindung annimmt.
export function useChannelSettingsForm(space: Space, conversation: Conversation): ChannelSettingsForm {
  const texts = useMessages().channel.settings;
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const form = useRecordForm(conversation, channelDraft);
  // Fehler an den Feldern erscheinen erst nach dem ersten Versuch zu speichern.
  const [checked, setChecked] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const spaceId = space.id;
  const conversationId = conversation.id;

  const mutation = $api.useMutation("patch", "/api/v1/spaces/{spaceId}/conversations/{conversationId}", {
    onSuccess: (saved) => {
      adoptConversation(queryClient, spaceId, saved);
      toast.success(texts.saved, { testId: "toast-channel-saved" });
      closeDialog();
    },
    onError: async (error) => {
      // Der Stand des Servers wird geholt, die Eingaben bleiben stehen: Bei einem Konflikt lässt das Formular wählen, sonst zeigt es, was sich inzwischen bedienen lässt.
      const reloaded = reloadConversation(queryClient, spaceId, conversationId).catch(() => null);
      if (hasErrorCode(error, "precondition_failed")) {
        await reloaded;
      }
    },
  });

  const base = channelDraft(conversation);
  const rights = channelRights(space.membership, conversation);
  // Der Entwurf enthält nur, was sich auf dem Stand des Servers bedienen lässt: Was dort inzwischen gesperrt ist (ein Event, ein neu geladener Stand nach einem Konflikt, ein verlorenes Recht), fällt weg, statt gesendet zu werden. Solange die Person über einen neueren Stand nicht entschieden hat, bleibt ihr Entwurf, wie sie ihn schrieb.
  const carried = carriedDraft(rights, base, form.changes);
  if (form.etag === conversation.etag && hasChanges(changedFields(carried, form.draft))) {
    form.change(() => carried);
  }
  const locks = channelLocks(rights, base, form.draft);
  const busy = mutation.isPending || mutation.isSuccess || confirming;
  useFormDialogGuard({ dirty: form.dirty, busy });

  // Geprüft wird nur, was die Person geändert hat: Ein Wert, der schon gespeichert ist, hält das Speichern nicht auf.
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
  const fieldOnly = atField && !hasOtherFieldErrors(mutation.error, FIELDS);
  // Den Konflikt zeigt das Formular selbst, sobald der neuere Stand geladen ist.
  const conflictShown = hasErrorCode(mutation.error, "precondition_failed") && form.outdated;

  // Wer weiterarbeitet oder den Konflikt auflöst, hat die Meldung zum letzten Versuch gesehen.
  const clearError = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };

  const confirmed = async (update: ReturnType<typeof channelUpdate>): Promise<boolean> => {
    if (update.main === true) {
      const { title, text, confirm } = texts.confirmMain;
      if (!(await alert({ title: title(conversation.name), description: text, confirm }))) {
        return false;
      }
    }
    if (update.private === true) {
      const { title, text, confirm } = texts.confirmPrivate;
      return alert({ title: title(conversation.name), description: text, confirm, tone: "danger" });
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
      if (busy || !form.dirty || form.outdated) {
        return;
      }
      setChecked(true);
      if (local.name !== null || local.topic !== null || local.description !== null) {
        return;
      }
      const update = channelUpdate(changes);
      setConfirming(true);
      const go = await confirmed(update);
      setConfirming(false);
      if (go) {
        mutation.mutate({
          params: { path: { spaceId, conversationId }, header: { "If-Match": form.etag } },
          body: update,
        });
      }
    },
    busy,
    nameError: checked ? (local.name ?? server.name) : null,
    topicError: checked ? (local.topic ?? server.topic) : null,
    descriptionError: checked ? (local.description ?? server.description) : null,
    error: mutation.isError && !fieldOnly && !conflictShown ? mutation.error : null,
  };
}
