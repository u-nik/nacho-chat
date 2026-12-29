import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import {
  EMPTY_LINK_DRAFT,
  type LinkDraft,
  linkCreate,
  linkTitleProblem,
  linkUrlProblem,
  withLink,
} from "@/lib/conversation-links";
import { conversationLinkKeys } from "@/lib/queries/conversation-links";
import { useMessages } from "@/messages";
import type { ConversationLinkList } from "@/types";
import type { LinkFieldErrors } from "./link-fields";

const FIELDS = ["title", "url"];

interface CreateLinkForm {
  draft: LinkDraft;
  setField: <K extends keyof LinkDraft>(field: K, value: LinkDraft[K]) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  errors: LinkFieldErrors;
  // An error that is not attached to any of the fields; otherwise null.
  error: unknown;
}

// State and flow of "Add link". The new link shows at the end of the row at once.
export function useCreateLinkForm(spaceId: string, conversationId: string): CreateLinkForm {
  const texts = useMessages().conversationLinks;
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const [draft, setDraft] = useState(EMPTY_LINK_DRAFT);
  // Errors at the fields appear only after the first attempt to add.
  const [checked, setChecked] = useState(false);
  const listKey = conversationLinkKeys.list(spaceId, conversationId);

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/links", {
    onSuccess: (link) => {
      queryClient.setQueryData<ConversationLinkList | null>(listKey, (list) => withLink(list, link));
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
      toast.success(texts.added({ title: link.title }), { testId: "toast-link-added" });
      closeDialog();
    },
    // Usually somebody else has changed the links in the meantime (the limit).
    onError: () => void queryClient.invalidateQueries({ queryKey: listKey, exact: true }),
  });

  const dirty = draft.title !== "" || draft.url !== "" || draft.emoji !== "";
  // Disabled even after success: no second link may be added until the dialog closes.
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty, busy });

  const local = { title: linkTitleProblem(draft.title), url: linkUrlProblem(draft.url) };
  const server = { title: fieldErrorCode(mutation.error, "title"), url: fieldErrorCode(mutation.error, "url") };
  const fieldOnly = (server.title !== null || server.url !== null) && !hasOtherFieldErrors(mutation.error, FIELDS);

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
      if (busy || local.title !== null || local.url !== null) {
        return;
      }
      mutation.mutate({ params: { path: { spaceId, conversationId } }, body: linkCreate(draft) });
    },
    busy,
    errors: {
      title: checked ? (local.title ?? server.title) : null,
      url: checked ? (local.url ?? server.url) : null,
    },
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
