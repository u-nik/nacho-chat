import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import {
  eventTypesProblem,
  NEW_SUBSCRIPTION,
  type SubscriptionDraft,
  subscriptionBody,
  subscriptionDraft,
  subscriptionUpdate,
  subscriptionUrlProblem,
  withSubscription,
} from "@/lib/event-subscriptions";
import { eventSubscriptionQueries } from "@/lib/queries/event-subscriptions";
import { trimSpace } from "@/lib/text";
import { useMessages } from "@/messages";
import type { Bot, CreatedEventSubscription, EventSubscription, Space } from "@/types";

const FIELDS = ["url", "eventTypes"] as const;
type Field = (typeof FIELDS)[number];

interface SubscriptionForm {
  form: RecordForm<EventSubscription | typeof NEW_SUBSCRIPTION, SubscriptionDraft>;
  submit: (event: FormEvent) => void;
  busy: boolean;
  errors: Record<Field, FieldErrorCode | null>;
  // An error that is not attached to any of the fields; otherwise null.
  error: unknown;
  // The subscription just created, with its secret: shown once, until the dialog closes.
  created: CreatedEventSubscription | null;
}

// State and flow of the form of an event subscription: creating one without `subscription`, changing `subscription`
// against the version the draft came from. Only what the person changed is sent; someone else's change meanwhile
// shows as a conflict. Saving waits for the address to answer the challenge. The secret of a new subscription is only
// in the answer; confirmed says it has been copied or put aside.
export function useSubscriptionForm(
  space: Space,
  bot: Bot,
  subscription: EventSubscription | null,
  confirmed: boolean,
): SubscriptionForm {
  const texts = useMessages().integrations.subscriptions;
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const form = useRecordForm<EventSubscription | typeof NEW_SUBSCRIPTION, SubscriptionDraft>(
    subscription ?? NEW_SUBSCRIPTION,
    subscriptionDraft,
  );
  // Errors at the fields appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);
  const listKey = eventSubscriptionQueries.list(space.id, bot.id).queryKey;
  const reload = () => queryClient.invalidateQueries({ queryKey: listKey });
  const put = (saved: EventSubscription) =>
    queryClient.setQueryData(listKey, (list) =>
      list === undefined ? list : { items: withSubscription(list.items, saved) },
    );

  const creation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/bots/{botId}/event-subscriptions", {
    onSuccess: (created) => {
      put(created.subscription);
      void reload();
    },
    onError: () => void reload(),
  });
  const update = $api.useMutation(
    "patch",
    "/api/v1/spaces/{spaceId}/bots/{botId}/event-subscriptions/{subscriptionId}",
    {
      onSuccess: (saved) => {
        put(saved);
        void reload();
        toast.success(texts.edit.saved, { testId: "toast-subscription-saved" });
        closeDialog();
      },
      // The newer state arrives with the list and the inputs stay: the form shows the conflict once it is loaded.
      onError: async (error) => {
        if (hasErrorCode(error, "precondition_failed")) {
          await reload();
          return;
        }
        void reload();
      },
    },
  );
  const mutation = subscription === null ? creation : update;
  const created = creation.data ?? null;

  // Disabled even after success: nothing is saved twice until the dialog closes.
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: created === null ? form.dirty : !confirmed, busy: mutation.isPending });

  const draft = form.draft;
  const local: Record<Field, FieldErrorCode | null> = {
    url: subscriptionUrlProblem(trimSpace(draft.url)),
    eventTypes: eventTypesProblem(draft.eventTypes),
  };
  const server = Object.fromEntries(FIELDS.map((field) => [field, fieldErrorCode(mutation.error, field)])) as Record<
    Field,
    FieldErrorCode | null
  >;
  const fieldOnly = FIELDS.some((field) => server[field] !== null) && !hasOtherFieldErrors(mutation.error, FIELDS);
  const conflictShown = hasErrorCode(mutation.error, "precondition_failed") && form.outdated;
  const clearError = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };

  return {
    form: {
      ...form,
      setField: (field, value) => {
        clearError();
        form.setField(field, value);
      },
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
    submit: (event) => {
      event.preventDefault();
      if (busy || form.outdated || (subscription !== null && !form.dirty)) {
        return;
      }
      setChecked(true);
      if (FIELDS.some((field) => local[field] !== null)) {
        return;
      }
      if (subscription === null) {
        creation.mutate({ params: { path: { spaceId: space.id, botId: bot.id } }, body: subscriptionBody(draft) });
        return;
      }
      update.mutate({
        params: {
          path: { spaceId: space.id, botId: bot.id, subscriptionId: subscription.id },
          header: { "If-Match": form.etag },
        },
        body: subscriptionUpdate(form.changes),
      });
    },
    busy,
    errors: Object.fromEntries(
      FIELDS.map((field) => [field, checked ? (local[field] ?? server[field]) : null]),
    ) as Record<Field, FieldErrorCode | null>,
    error: mutation.isError && !fieldOnly && !conflictShown ? mutation.error : null,
    created,
  };
}
