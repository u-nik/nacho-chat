import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import {
  type CommandDraft,
  commandBody,
  commandBotProblem,
  commandDescriptionProblem,
  commandDraft,
  commandNameProblem,
  commandUpdate,
  commandUrlProblem,
  commandUsageProblem,
} from "@/lib/custom-commands";
import { botKeys } from "@/lib/queries/bots";
import { commandQueries } from "@/lib/queries/commands";
import { customCommandQueries } from "@/lib/queries/custom-commands";
import { memberKeys } from "@/lib/queries/members";
import { trimSpace } from "@/lib/text";
import { useMessages } from "@/messages";
import type { CreatedCustomCommand, CustomCommand, Space } from "@/types";

const FIELDS = ["name", "usageHint", "description", "url", "bot.name"] as const;
type Field = (typeof FIELDS)[number];

// What the form of a new command starts from: a record without a version, which nothing replaces.
const NEW_COMMAND = { etag: "", name: "", usageHint: "", description: "", url: "", mentions: false };

interface CommandForm {
  form: RecordForm<CustomCommand | typeof NEW_COMMAND, CommandDraft>;
  submit: (event: FormEvent) => void;
  busy: boolean;
  errors: Record<Field, FieldErrorCode | null>;
  // An error that is not attached to any of the fields; otherwise null.
  error: unknown;
  // The command just created, with its secret: shown once, until the dialog closes.
  created: CreatedCustomCommand | null;
}

// State and flow of the form of a custom command: creating one without `command`, changing `command` against the
// version the draft came from. Only what the person changed is sent; someone else's change meanwhile shows as a
// conflict. The secret of a new command is only in the answer; confirmed says it has been copied or put aside.
export function useCommandForm(space: Space, command: CustomCommand | null, confirmed: boolean): CommandForm {
  const texts = useMessages().integrations.commands;
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const form = useRecordForm<CustomCommand | typeof NEW_COMMAND, CommandDraft>(command ?? NEW_COMMAND, commandDraft);
  // Errors at the fields appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);
  const listKey = customCommandQueries.list(space.id).queryKey;
  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: commandQueries.list(space.id).queryKey });
    return queryClient.invalidateQueries({ queryKey: listKey });
  };
  const put = (saved: CustomCommand) =>
    queryClient.setQueryData(listKey, (list) => {
      if (list === undefined) {
        return list;
      }
      const others = list.items.filter((entry) => entry.id !== saved.id);
      return { items: [...others, saved].sort((a, b) => a.name.localeCompare(b.name)) };
    });

  const creation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/custom-commands", {
    onSuccess: (created) => {
      put(created.command);
      void reload();
      // A new bot is in the list of bots and among the members a selection offers.
      void queryClient.invalidateQueries({ queryKey: botKeys.ofSpace(space.id) });
      void queryClient.invalidateQueries({ queryKey: memberKeys.ofSpace(space.id) });
    },
    onError: () => void reload(),
  });
  const update = $api.useMutation("patch", "/api/v1/spaces/{spaceId}/custom-commands/{commandId}", {
    onSuccess: (saved) => {
      put(saved);
      void reload();
      toast.success(texts.edit.saved, { testId: "toast-command-saved" });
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
  });
  const mutation = command === null ? creation : update;
  const created = creation.data ?? null;

  // Disabled even after success: nothing is saved twice until the dialog closes.
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: created === null ? form.dirty : !confirmed, busy: mutation.isPending });

  const draft = form.draft;
  const local: Record<Field, FieldErrorCode | null> = {
    name: commandNameProblem(trimSpace(draft.name).replace(/^\//, "")),
    usageHint: commandUsageProblem(trimSpace(draft.usageHint)),
    description: commandDescriptionProblem(trimSpace(draft.description)),
    url: commandUrlProblem(trimSpace(draft.url)),
    "bot.name": command === null ? commandBotProblem(draft) : null,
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
      if (busy || form.outdated || (command !== null && !form.dirty)) {
        return;
      }
      setChecked(true);
      if (FIELDS.some((field) => local[field] !== null)) {
        return;
      }
      if (command === null) {
        creation.mutate({ params: { path: { spaceId: space.id } }, body: commandBody(draft) });
        return;
      }
      update.mutate({
        params: { path: { spaceId: space.id, commandId: command.id }, header: { "If-Match": form.etag } },
        body: commandUpdate(form.changes),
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
