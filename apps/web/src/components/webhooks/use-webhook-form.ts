import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { botKeys } from "@/lib/queries/bots";
import { conversationQueries } from "@/lib/queries/conversations";
import { memberKeys } from "@/lib/queries/members";
import { webhookQueries } from "@/lib/queries/webhooks";
import {
  EMPTY_WEBHOOK_DRAFT,
  NEW_BOT,
  type WebhookDraft,
  webhookBody,
  webhookDraftChanged,
  webhookNameProblem,
} from "@/lib/webhooks";
import type { Conversation, CreatedIncomingWebhook, Space } from "@/types";

const FIELDS = ["bot.name"];

interface WebhookForm {
  draft: WebhookDraft;
  setField: <K extends keyof WebhookDraft>(field: K, value: WebhookDraft[K]) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  // Unsaved input: closing asks first.
  dirty: boolean;
  nameError: FieldErrorCode | null;
  error: unknown;
}

// State and flow of "Create webhook". The address is only in the answer: onCreated hands it on to be shown once.
export function useWebhookForm(
  space: Space,
  conversation: Conversation,
  onCreated: (created: CreatedIncomingWebhook) => void,
): WebhookForm {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(EMPTY_WEBHOOK_DRAFT);
  const [checked, setChecked] = useState(false);
  const listKey = webhookQueries.list(space.id, conversation.id).queryKey;

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/webhooks", {
    onSuccess: (created) => {
      queryClient.setQueryData(listKey, (list) =>
        list === undefined ? list : { items: [created.webhook, ...list.items] },
      );
      void queryClient.invalidateQueries({ queryKey: listKey });
      // A new bot is in the list of bots and among the members a selection offers; any bot is now in the channel.
      void queryClient.invalidateQueries({ queryKey: botKeys.ofSpace(space.id) });
      void queryClient.invalidateQueries({ queryKey: memberKeys.ofSpace(space.id) });
      void queryClient.invalidateQueries({ queryKey: conversationQueries.members(space.id, conversation.id).queryKey });
      onCreated(created);
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: listKey }),
  });

  const busy = mutation.isPending;
  const local = webhookNameProblem(draft);
  const server = fieldErrorCode(mutation.error, "bot.name");
  const fieldOnly = server !== null && !hasOtherFieldErrors(mutation.error, FIELDS);

  return {
    draft,
    setField: (field, value) => {
      if (mutation.isError) {
        mutation.reset();
      }
      setDraft((current) => ({ ...current, [field]: value }));
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || local !== null) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId: space.id, conversationId: conversation.id } },
        body: webhookBody(draft),
      });
    },
    busy,
    dirty: webhookDraftChanged(draft),
    nameError: checked && draft.botId === NEW_BOT ? (local ?? server) : null,
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
