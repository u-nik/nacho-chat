import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { timeZoneName } from "@/lib/format";
import { botKeys } from "@/lib/queries/bots";
import { memberKeys } from "@/lib/queries/members";
import { workflowKeys, workflowQueries } from "@/lib/queries/workflows";
import {
  createDraftChanged,
  createProblems,
  EMPTY_WORKFLOW_CREATE,
  NEW_BOT,
  proposedTimeZone,
  type WorkflowCreateDraft,
  withoutSecret,
  workflowCreateBody,
} from "@/lib/workflows";
import type { Space } from "@/types";

const FIELDS = ["name", "bot.name"];

interface CreateWorkflowForm {
  draft: WorkflowCreateDraft;
  setField: <K extends keyof WorkflowCreateDraft>(field: K, value: WorkflowCreateDraft[K]) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  nameError: FieldErrorCode | null;
  botNameError: FieldErrorCode | null;
  error: unknown;
}

// State and flow of "New workflow": a draft with its name and its bot, in the browser's time zone. Afterwards the
// editor opens on it.
export function useCreateWorkflowForm(space: Space): CreateWorkflowForm {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const closeDialog = useCloseFormDialog();
  const [draft, setDraft] = useState(EMPTY_WORKFLOW_CREATE);
  // Errors at the fields appear only after the first attempt to create.
  const [checked, setChecked] = useState(false);

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/workflows", {
    onSuccess: async (created) => {
      // A new workflow has no step yet, so the answer carries no secret; none is ever kept.
      const workflow = withoutSecret(created);
      // The record the answer carries is in the cache; the editor's loader still asks for the current one.
      queryClient.setQueryData(workflowQueries.detail(space.id, workflow.id).queryKey, workflow);
      void queryClient.invalidateQueries({ queryKey: workflowKeys.ofSpace(space.id) });
      // A new bot is in the list of bots and in the member list.
      void queryClient.invalidateQueries({ queryKey: botKeys.ofSpace(space.id) });
      void queryClient.invalidateQueries({ queryKey: memberKeys.ofSpace(space.id) });
      await navigate({
        to: "/s/$slug/workflows/$workflowId",
        params: { slug: space.slug, workflowId: workflow.id },
      });
      closeDialog();
    },
    // Somebody may have taken the last place meanwhile: the list shows how it stands.
    onError: () => void queryClient.invalidateQueries({ queryKey: workflowKeys.ofSpace(space.id) }),
  });

  // Disabled even after success: no second workflow may be created until the dialog closes.
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: createDraftChanged(draft), busy });
  const local = createProblems(draft);
  const server = { name: fieldErrorCode(mutation.error, "name"), botName: fieldErrorCode(mutation.error, "bot.name") };
  const fieldOnly = (server.name !== null || server.botName !== null) && !hasOtherFieldErrors(mutation.error, FIELDS);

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
      if (busy || local.name !== null || local.botName !== null) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId: space.id } },
        body: workflowCreateBody(draft, proposedTimeZone(timeZoneName())),
      });
    },
    busy,
    nameError: checked ? (local.name ?? server.name) : null,
    botNameError: checked && draft.botId === NEW_BOT ? (local.botName ?? server.botName) : null,
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
