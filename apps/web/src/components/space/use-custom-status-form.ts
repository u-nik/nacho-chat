import { useQuery, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { STATUS_SUGGESTIONS } from "@/constants/custom-status";
import { LIMITS } from "@/constants/limits";
import { $api } from "@/lib/api/client";
import { fieldErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { customEmojiIdOf } from "@/lib/custom-emoji";
import {
  readRecentStatuses,
  type StatusDraft,
  type StatusOffer,
  sameLook,
  shownStatus,
  statusDraft,
  statusProblems,
  statusUpdate,
  withOffer,
  withRecentStatus,
} from "@/lib/custom-status";
import { customEmojiQueries } from "@/lib/queries/custom-emoji";
import { memberQueries } from "@/lib/queries/members";
import { readAccountValue, writeAccountValue } from "@/lib/storage";
import { textWith } from "@/lib/texts";
import { useMessages } from "@/messages";
import type { CustomEmojiRef, Space } from "@/types";
import { adoptOwnStatus } from "./use-own-custom-status";

const FIELDS = ["emoji", "text", "expiresAt"];

interface FieldProblem {
  message: string;
  code: string;
}

export interface CustomStatusForm {
  draft: StatusDraft;
  change: (change: Partial<StatusDraft>) => void;
  // The statuses used last in this Space, then those Nacho suggests.
  offers: StatusOffer[];
  take: (offer: StatusOffer) => void;
  // The emoji of the Space that a token stands for, as far as the Space still has it.
  customEmoji: (emoji: string) => CustomEmojiRef | undefined;
  // Whether there is a pause to choose at all: a pod of an earlier release knows none.
  pauseOffered: boolean;
  textProblem: FieldProblem | null;
  endProblem: FieldProblem | null;
  // An error of the last attempt that belongs to no field; otherwise null.
  error: unknown;
  submit: () => void;
  busy: boolean;
}

// The form for the status of one's own in a Space. It starts with the status the person has; its end stays to the second
// until they choose another.
export function useCustomStatusForm(space: Space): CustomStatusForm {
  const texts = useMessages().customStatus;
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const account = useSignedInAccount();
  const { memberId } = space.membership;
  const { data: own } = useSuspenseQuery(memberQueries.one(space.id, memberId));
  const pausing = account.pausedByStatusOf?.includes(memberId) ?? false;
  const recentKey = `recent-statuses:${space.id}` as const;
  const [initial] = useState(() => {
    const status = shownStatus(own.customStatus, Date.now());
    return {
      draft: statusDraft(status, pausing, new Date()),
      status,
      recent: readRecentStatuses(readAccountValue(account.id, recentKey)),
    };
  });
  const [held, setDraft] = useState(initial.draft);
  const [touched, setTouched] = useState(false);
  // Errors at the fields appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);
  const spaceEmoji = useQuery(customEmojiQueries.list(space.id));
  // Loaded since the form opened: an older list may not know an emoji that was added on another device.
  const emojiKnown = spaceEmoji.isSuccess && spaceEmoji.isFetchedAfterMount;

  const customEmoji = (emoji: string): CustomEmojiRef | undefined => {
    const id = customEmojiIdOf(emoji);
    if (id === null) {
      return undefined;
    }
    // Until then, the status knows its own.
    const current = initial.status?.customEmoji;
    return (
      spaceEmoji.data?.items.find((entry) => entry.id === id) ??
      (emojiKnown || current?.id !== id ? undefined : current)
    );
  };
  // An emoji the Space no longer has counts as none: the server refuses it.
  const gone = emojiKnown && customEmojiIdOf(held.emoji) !== null && customEmoji(held.emoji) === undefined;
  const draft = gone ? { ...held, emoji: "" } : held;
  const recent = initial.recent.filter(
    (offer) => customEmojiIdOf(offer.emoji) === null || customEmoji(offer.emoji) !== undefined,
  );
  const suggested = STATUS_SUGGESTIONS.map(({ kind, emoji, end }) => ({ emoji, end, text: texts.suggestions[kind] }));

  const mutation = $api.useMutation("put", "/api/v1/spaces/{spaceId}/members/me/status", {
    onSuccess: (member, { params, body }) => {
      adoptOwnStatus(queryClient, params.path.spaceId, member, pausing || body.pauseNotifications === true);
      const used = { emoji: draft.emoji, text: body.text ?? "", end: draft.end };
      // Read anew: another tab may have added one meanwhile.
      const before = readRecentStatuses(readAccountValue(account.id, recentKey));
      writeAccountValue(account.id, recentKey, JSON.stringify(withRecentStatus(before, used)));
      closeDialog();
    },
  });
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: touched, busy });

  // The end the status has already, as long as nobody changed it: the fields show it only to the minute.
  const expiresAt = initial.status?.expiresAt ?? null;
  const kept =
    expiresAt !== null && draft.end === "custom" && draft.time === initial.draft.time ? new Date(expiresAt) : null;

  const edit = (next: StatusDraft) => {
    if (mutation.isError) {
      mutation.reset();
    }
    setTouched(true);
    setDraft(next);
  };

  const problems = statusProblems(draft, kept, new Date());
  const refusedText =
    fieldErrorCode(mutation.error, "text") !== null
      ? "invalid"
      : fieldErrorCode(mutation.error, "emoji") !== null
        ? "emoji"
        : null;
  const refusedEnd = fieldErrorCode(mutation.error, "expiresAt");
  const textCode = checked ? (problems.text ?? refusedText) : null;
  const endCode = checked ? (problems.end ?? (refusedEnd === null ? null : "server")) : null;
  const refused = refusedText !== null || refusedEnd !== null;

  return {
    draft,
    change: (change) => {
      const next = { ...held, ...change };
      // Without an end there is nothing for a pause to end with.
      edit(next.end === "never" ? { ...next, pause: false } : next);
    },
    offers: [...recent, ...suggested.filter((offer) => !recent.some((used) => sameLook(used, offer)))],
    take: (offer) => edit(withOffer(draft, offer, new Date())),
    customEmoji,
    pauseOffered: account.quietTime !== undefined,
    textProblem:
      textCode === null
        ? null
        : { code: textCode, message: textWith(texts.textProblems[textCode], { max: LIMITS.customStatusLength }) },
    endProblem:
      endCode === null
        ? null
        : { code: endCode, message: textWith(texts.endProblems[endCode], { days: LIMITS.customStatusMaxDays }) },
    error: mutation.isError && !(refused && !hasOtherFieldErrors(mutation.error, FIELDS)) ? mutation.error : null,
    submit: () => {
      setChecked(true);
      const now = new Date();
      const found = statusProblems(draft, kept, now);
      if (busy || found.text !== null || found.end !== null) {
        return;
      }
      mutation.mutate({ params: { path: { spaceId: space.id } }, body: statusUpdate(draft, kept, now) });
    },
    busy,
  };
}
