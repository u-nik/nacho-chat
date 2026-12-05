import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { channelCreate, channelNameProblem, descriptionProblem, topicProblem } from "@/lib/channels";
import { adoptConversation } from "@/lib/queries/sync";
import { trimSpace } from "@/lib/text";
import { useMessages } from "@/messages";
import type { ChannelCreateDraft, Space } from "@/types";

const FIELDS = ["name", "topic", "description"];

const EMPTY: ChannelCreateDraft = { name: "", private: false, topic: "", description: "" };

interface CreateChannelForm {
  draft: ChannelCreateDraft;
  setField: <K extends keyof ChannelCreateDraft>(field: K, value: ChannelCreateDraft[K]) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  // `taken`: Der Server meldet den Namen als vergeben (`channel_name_taken`).
  nameError: FieldErrorCode | "taken" | null;
  topicError: FieldErrorCode | null;
  descriptionError: FieldErrorCode | null;
  // Ein Fehler, der an keinem der Felder hängt; sonst null.
  error: unknown;
}

// Zustand und Ablauf von „Channel anlegen“. Danach öffnet der neue Channel.
export function useCreateChannelForm(space: Space): CreateChannelForm {
  const texts = useMessages().channel.create;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const closeDialog = useCloseFormDialog();
  const [draft, setDraft] = useState(EMPTY);
  // Fehler an den Feldern erscheinen erst nach dem ersten Versuch anzulegen.
  const [checked, setChecked] = useState(false);

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/channels", {
    onSuccess: async (channel) => {
      // Die Ansicht des neuen Channels sucht ihn in der eigenen Liste: Die Antwort trägt ihn.
      adoptConversation(queryClient, space.id, channel);
      await navigate({ to: "/s/$slug/c/$conversationId", params: { slug: space.slug, conversationId: channel.id } });
      toast.success(texts.created(channel.name), { testId: "toast-channel-created" });
      closeDialog();
    },
  });

  const dirty = draft.name !== "" || draft.topic !== "" || draft.description !== "" || draft.private;
  // Auch nach dem Erfolg gesperrt: Bis der Dialog schließt, darf kein zweiter Channel entstehen.
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty, busy });

  const local = {
    name: channelNameProblem(trimSpace(draft.name)),
    topic: topicProblem(trimSpace(draft.topic)),
    description: descriptionProblem(draft.description),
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

  return {
    draft,
    setField: (field, value) => {
      // Wer weiterschreibt, hat die Meldung zum letzten Versuch gesehen.
      if (mutation.isError) {
        mutation.reset();
      }
      setDraft((current) => ({ ...current, [field]: value }));
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || local.name !== null || local.topic !== null || local.description !== null) {
        return;
      }
      mutation.mutate({ params: { path: { spaceId: space.id } }, body: channelCreate(draft) });
    },
    busy,
    nameError: checked ? (local.name ?? server.name) : null,
    topicError: checked ? (local.topic ?? server.topic) : null,
    descriptionError: checked ? (local.description ?? server.description) : null,
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
