import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { $api } from "@/lib/api/client";
import { fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import {
  type LinkDraft,
  linkDraft,
  linkTitleProblem,
  linkUpdate,
  linkUrlProblem,
  withLink,
} from "@/lib/conversation-links";
import { conversationLinkKeys } from "@/lib/queries/conversation-links";
import { useMessages } from "@/messages";
import type { ConversationLink, ConversationLinkList } from "@/types";
import type { LinkFieldErrors } from "./link-fields";

const FIELDS = ["title", "url"];

interface EditLinkForm {
  form: RecordForm<ConversationLink, LinkDraft>;
  setField: <K extends keyof LinkDraft>(field: K, value: LinkDraft[K]) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  errors: LinkFieldErrors;
  // An error that is not attached to any of the fields; otherwise null.
  error: unknown;
}

// A link's title, address and emoji as one form with If-Match: draft and ETag come from the same list. Only what the
// person changed goes to the server.
export function useEditLinkForm(spaceId: string, conversationId: string, link: ConversationLink): EditLinkForm {
  const texts = useMessages().conversationLinks;
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const form = useRecordForm(link, linkDraft);
  // Errors at the fields appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);
  const listKey = conversationLinkKeys.list(spaceId, conversationId);

  const mutation = $api.useMutation("patch", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/links/{linkId}", {
    onSuccess: (saved) => {
      queryClient.setQueryData<ConversationLinkList | null>(listKey, (list) => withLink(list, saved));
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
      toast.success(texts.saved, { testId: "toast-link-saved" });
      closeDialog();
    },
    // The server's state is fetched and the inputs stay: on a conflict the form lets the person choose.
    onError: () => void queryClient.invalidateQueries({ queryKey: listKey, exact: true }),
  });

  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: form.dirty, busy });

  // Only what the person changed is validated: a value that is already saved does not hold up saving.
  const { changes } = form;
  const local = {
    title: changes.title === undefined ? null : linkTitleProblem(changes.title),
    url: changes.url === undefined ? null : linkUrlProblem(changes.url),
  };
  const server = { title: fieldErrorCode(mutation.error, "title"), url: fieldErrorCode(mutation.error, "url") };
  const fieldOnly = (server.title !== null || server.url !== null) && !hasOtherFieldErrors(mutation.error, FIELDS);
  // The form itself shows the conflict as soon as the newer state is loaded.
  const conflictShown = hasErrorCode(mutation.error, "precondition_failed") && form.outdated;

  // Whoever keeps working or resolves the conflict has seen the message about the last attempt.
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
      },
      rebase: () => {
        clearError();
        form.rebase();
      },
    },
    setField: (field, value) => {
      clearError();
      form.setField(field, value);
    },
    submit: (event) => {
      event.preventDefault();
      if (busy || !form.dirty || form.outdated) {
        return;
      }
      setChecked(true);
      if (local.title !== null || local.url !== null) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId, conversationId, linkId: link.id }, header: { "If-Match": form.etag } },
        body: linkUpdate(changes),
      });
    },
    busy,
    errors: {
      title: checked ? (local.title ?? server.title) : null,
      url: checked ? (local.url ?? server.url) : null,
    },
    error: mutation.isError && !fieldOnly && !conflictShown ? mutation.error : null,
  };
}
