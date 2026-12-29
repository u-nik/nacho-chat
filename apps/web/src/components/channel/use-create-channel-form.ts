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
  // `taken`: the server reports the name as taken (`channel_name_taken`).
  nameError: FieldErrorCode | "taken" | null;
  topicError: FieldErrorCode | null;
  descriptionError: FieldErrorCode | null;
  // An error that is not attached to any of the fields; otherwise null.
  error: unknown;
}

// State and flow of "Create channel". Afterwards the new channel opens.
export function useCreateChannelForm(space: Space): CreateChannelForm {
  const texts = useMessages().channel.create;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const closeDialog = useCloseFormDialog();
  const [draft, setDraft] = useState(EMPTY);
  // Errors at the fields appear only after the first attempt to create.
  const [checked, setChecked] = useState(false);

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/channels", {
    onSuccess: async (channel) => {
      // The new channel's view looks for it in the person's list: the response carries it.
      adoptConversation(queryClient, space.id, channel);
      await navigate({ to: "/s/$slug/c/$conversationId", params: { slug: space.slug, conversationId: channel.id } });
      toast.success(texts.created({ name: channel.name }), { testId: "toast-channel-created" });
      closeDialog();
    },
  });

  const dirty = draft.name !== "" || draft.topic !== "" || draft.description !== "" || draft.private;
  // Disabled even after success: no second channel may be created until the dialog closes.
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
      // Whoever keeps typing has seen the message about the last attempt.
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
