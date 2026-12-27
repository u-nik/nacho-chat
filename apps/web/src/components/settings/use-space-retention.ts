import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { useUnsavedGuard } from "@/components/form/use-unsaved-guard";
import { useShorterPeriod } from "@/components/retention/use-shorter-period";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { countDueInSpace } from "@/lib/queries/retention-counts";
import { spaceQueries } from "@/lib/queries/spaces";
import { isShorter, type KeptFor, type PeriodInput, parsePeriod, periodAt, spaceInput } from "@/lib/retention";
import { withKnownUsage, withSpace } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

export const RETENTION_SCOPES = ["channels", "directMessages"] as const;
type RetentionScope = (typeof RETENTION_SCOPES)[number];

type RetentionDraft = Record<RetentionScope, PeriodInput>;

function draftOf(space: Space): RetentionDraft {
  return {
    channels: spaceInput(space.retention?.channels),
    directMessages: spaceInput(space.retention?.directMessages),
  };
}

interface SpaceRetention {
  space: Space;
  form: RecordForm<Space, RetentionDraft>;
  // What applies now, and what waits.
  kept: Record<RetentionScope, KeptFor>;
  invalid: Record<RetentionScope, boolean>;
  submit: (event: FormEvent) => void;
  takeBack: (scope: RetentionScope) => void;
  busy: boolean;
  error: unknown;
}

// After how many days the Space deletes messages, as a form of its own with If-Match: only owners set it, and what
// deletes sooner asks first.
export function useSpaceRetention(spaceId: string): SpaceRetention {
  const texts = useMessages().retention;
  const queryClient = useQueryClient();
  const detail = spaceQueries.detail(spaceId);
  const { data: space } = useSuspenseQuery(detail);
  const form = useRecordForm(space, draftOf);
  const shorter = useShorterPeriod();
  // Errors at the fields appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);
  useUnsavedGuard(form.dirty);

  const mutation = $api.useMutation("put", "/api/v1/spaces/{spaceId}/retention", {
    onSuccess: (saved) => {
      form.adopt(saved);
      setChecked(false);
      queryClient.setQueryData(detail.queryKey, (previous) => withKnownUsage(previous, saved));
      queryClient.setQueryData(spaceQueries.list().queryKey, (list) => withSpace(list, saved));
    },
    onError: async (error) => {
      // As in the form above: a lost permission shows at once, and a conflict lets the person choose.
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
      if (hasErrorCode(error, "precondition_failed")) {
        await queryClient.invalidateQueries({ queryKey: detail.queryKey });
      }
    },
  });

  const now = Date.now();
  const kept = {
    channels: periodAt(space.retention?.channels, now),
    directMessages: periodAt(space.retention?.directMessages, now),
  };
  const chosen = { channels: parsePeriod(form.draft.channels), directMessages: parsePeriod(form.draft.directMessages) };
  const busy = mutation.isPending || shorter.asking;
  const conflictShown = hasErrorCode(mutation.error, "precondition_failed") && form.outdated;

  const clearError = () => {
    shorter.clearError();
    if (mutation.isError) {
      mutation.reset();
    }
  };
  const save = (channels: number | null, directMessages: number | null, done: string) => {
    mutation.mutate(
      { params: { path: { spaceId }, header: { "If-Match": form.etag } }, body: { channels, directMessages } },
      { onSuccess: () => toast.success(done, { testId: "toast-retention-saved" }) },
    );
  };

  return {
    space,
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
    kept,
    invalid: {
      channels: checked && chosen.channels === null,
      directMessages: checked && chosen.directMessages === null,
    },
    submit: async (event) => {
      event.preventDefault();
      if (busy || !form.dirty || form.outdated) {
        return;
      }
      setChecked(true);
      const { channels, directMessages } = chosen;
      if (channels === null || directMessages === null) {
        return;
      }
      clearError();
      const sooner = RETENTION_SCOPES.flatMap((scope) => {
        const days = chosen[scope]?.days ?? null;
        return form.changes[scope] !== undefined && days !== null && isShorter(days, kept[scope].days)
          ? [{ scope: texts[scope], days, count: () => countDueInSpace(queryClient, spaceId, scope, days) }]
          : [];
      });
      if (await shorter.confirm(sooner)) {
        save(channels.days, directMessages.days, texts.saved);
      }
    },
    takeBack: (scope) => {
      if (busy || form.dirty) {
        return;
      }
      clearError();
      // The other period stays as it is set, also one that waits.
      const set = { channels: chosen.channels?.days ?? null, directMessages: chosen.directMessages?.days ?? null };
      const back = { ...set, [scope]: kept[scope].days };
      save(back.channels, back.directMessages, texts.takenBack);
    },
    busy,
    error: shorter.error ?? (mutation.isError && !conflictShown ? mutation.error : null),
  };
}
