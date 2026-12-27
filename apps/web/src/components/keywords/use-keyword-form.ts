import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { useUnsavedGuard } from "@/components/form/use-unsaved-guard";
import { $api } from "@/lib/api/client";
import { fieldErrors, hasErrorCode } from "@/lib/api/errors";
import { type KeywordEntries, keywordsAsText, readKeywords, refusedKeywords } from "@/lib/keywords";
import { keywordQueries } from "@/lib/queries/keywords";
import { useMessages } from "@/messages";
import type { KeywordList, Space } from "@/types";

type KeywordDraft = {
  text: string;
};

const keywordDraft = (list: KeywordList): KeywordDraft => ({ text: keywordsAsText(list.keywords) });

interface KeywordForm {
  form: RecordForm<KeywordList, KeywordDraft>;
  setText: (text: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  // What keeps the list from being saved; null before the first attempt and while nothing does.
  refused: KeywordEntries | null;
  // An error that does not concern the entries; otherwise null.
  error: unknown;
}

// The person's keywords as a form with If-Match: the server takes the whole list at once.
export function useKeywordForm(space: Space, list: KeywordList): KeywordForm {
  const texts = useMessages().keywords;
  const queryClient = useQueryClient();
  const form = useRecordForm(list, keywordDraft);
  // Errors at the field appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);
  useUnsavedGuard(form.dirty);
  const listKey = keywordQueries.list(space.id).queryKey;

  const mutation = $api.useMutation("put", "/api/v1/spaces/{spaceId}/members/me/keywords", {
    onSuccess: async (saved) => {
      // A fetch that began before the change would bring the old list back.
      await queryClient.cancelQueries({ queryKey: listKey, exact: true });
      form.adopt(saved);
      queryClient.setQueryData(listKey, saved);
      setChecked(false);
      toast.success(texts.saved, { testId: "toast-keywords-saved" });
    },
    onError: async (error) => {
      // The newer state is fetched and the input stays: the form shows the conflict and lets the person choose.
      if (hasErrorCode(error, "precondition_failed")) {
        await queryClient.invalidateQueries({ queryKey: listKey, exact: true });
      }
    },
  });

  const entries = readKeywords(form.draft.text);
  const invalid = entries.tooMany || entries.problems.length > 0;
  const fromServer = refusedKeywords(fieldErrors(mutation.error), mutation.variables?.body.keywords ?? []);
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
    setText: (text) => {
      clearError();
      form.setField("text", text);
    },
    submit: (event) => {
      event.preventDefault();
      if (mutation.isPending || !form.dirty || form.outdated) {
        return;
      }
      setChecked(true);
      if (invalid) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId: space.id }, header: { "If-Match": form.etag } },
        body: { keywords: entries.keywords },
      });
    },
    busy: mutation.isPending,
    refused: checked ? (invalid ? entries : fromServer) : null,
    error: mutation.isError && fromServer === null && !conflictShown ? mutation.error : null,
  };
}
