import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { type BotDraft, botBody, botDescriptionProblem, botDraft, botNameProblem, botUpdate } from "@/lib/bots";
import { prependListItem, replaceListItem } from "@/lib/lists";
import { botQueries } from "@/lib/queries/bots";
import { trimSpace } from "@/lib/text";
import { useMessages } from "@/messages";
import type { Bot, Space } from "@/types";

const FIELDS = ["name", "description"];

// What the form of a new bot starts from: a record without a version, which nothing replaces.
const NEW_BOT = { etag: "", name: "", description: "" };

interface BotForm {
  form: RecordForm<Bot | typeof NEW_BOT, BotDraft>;
  submit: (event: FormEvent) => void;
  busy: boolean;
  nameError: FieldErrorCode | null;
  descriptionError: FieldErrorCode | null;
  // An error that is not attached to any of the fields; otherwise null.
  error: unknown;
}

// State and flow of the form of a bot: creating one without `bot`, changing name and description of `bot` against the
// version the draft came from. Only what the person changed is sent; someone else's change meanwhile shows as a
// conflict.
export function useBotForm(space: Space, bot: Bot | null): BotForm {
  const texts = useMessages().integrations;
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const form = useRecordForm<Bot | typeof NEW_BOT, BotDraft>(bot ?? NEW_BOT, botDraft);
  // Errors at the fields appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);
  const listKey = botQueries.list(space.id).queryKey;
  const reload = () => queryClient.invalidateQueries({ queryKey: listKey });

  const creation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/bots", {
    onSuccess: (created) => {
      queryClient.setQueryData(listKey, (list) => prependListItem(list, created));
      void reload();
      toast.success(texts.create.created({ name: created.name }), { testId: "toast-bot-created" });
      closeDialog();
    },
    onError: () => void reload(),
  });
  const update = $api.useMutation("patch", "/api/v1/spaces/{spaceId}/bots/{botId}", {
    onSuccess: (saved) => {
      queryClient.setQueryData(listKey, (list) => replaceListItem(list, saved));
      void reload();
      toast.success(texts.edit.saved, { testId: "toast-bot-saved" });
      closeDialog();
    },
    // The newer state arrives with the list and the inputs stay: the form shows the conflict once it is loaded,
    // not a general error before that.
    onError: async (error) => {
      if (hasErrorCode(error, "precondition_failed")) {
        await reload();
        return;
      }
      void reload();
    },
  });
  const mutation = bot === null ? creation : update;

  // Disabled even after success: nothing is saved twice until the dialog closes.
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: form.dirty, busy });

  const local = {
    name: botNameProblem(trimSpace(form.draft.name)),
    description: botDescriptionProblem(trimSpace(form.draft.description)),
  };
  const server = {
    name: fieldErrorCode(mutation.error, "name"),
    description: fieldErrorCode(mutation.error, "description"),
  };
  const fieldOnly =
    (server.name !== null || server.description !== null) && !hasOtherFieldErrors(mutation.error, FIELDS);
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
      if (busy || form.outdated || (bot !== null && !form.dirty)) {
        return;
      }
      setChecked(true);
      if (local.name !== null || local.description !== null) {
        return;
      }
      if (bot === null) {
        creation.mutate({ params: { path: { spaceId: space.id } }, body: botBody(form.draft) });
        return;
      }
      update.mutate({
        params: { path: { spaceId: space.id, botId: bot.id }, header: { "If-Match": form.etag } },
        body: botUpdate(form.changes),
      });
    },
    busy,
    nameError: checked ? (local.name ?? server.name) : null,
    descriptionError: checked ? (local.description ?? server.description) : null,
    error: mutation.isError && !fieldOnly && !conflictShown ? mutation.error : null,
  };
}
