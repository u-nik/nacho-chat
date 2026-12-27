import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { useShorterPeriod } from "@/components/retention/use-shorter-period";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { countDueInChannel } from "@/lib/queries/retention-counts";
import {
  channelInput,
  channelPeriodAt,
  choiceBefore,
  daysOf,
  isOwnChangeAhead,
  isShorter,
  type KeptFor,
  type PeriodChoice,
  type PeriodInput,
  parsePeriod,
  periodAt,
} from "@/lib/retention";
import { useMessages } from "@/messages";
import type { ConversationRetention, ConversationRetentionState, Space } from "@/types";

// A channel as far as its retention is concerned: one the person sees, or a private one they do not belong to.
export interface RetainedChannel {
  id: string;
  etag: string;
  retention?: ConversationRetention | null;
}

interface ChannelRetentionOptions {
  onSaved: (state: ConversationRetentionState) => void;
  // Somebody else changed the channel meanwhile: what is known of it reloads.
  onStale: () => Promise<unknown>;
}

export interface ChannelRetention {
  form: RecordForm<RetainedChannel, { period: PeriodInput }>;
  kept: KeptFor;
  // What the Space sets for its channels.
  space: KeptFor;
  invalid: boolean;
  submit: (event: FormEvent) => void;
  // null: no change of the channel's own waits.
  takeBack: (() => void) | null;
  busy: boolean;
  error: unknown;
}

function draftOf(channel: RetainedChannel): { period: PeriodInput } {
  return { period: channelInput(channel.retention) };
}

// The period of its own that owners give a channel, or that it follows the Space (specification 3.35): with If-Match, and
// what deletes sooner asks first.
export function useChannelRetention(
  space: Space,
  channel: RetainedChannel,
  { onSaved, onStale }: ChannelRetentionOptions,
): ChannelRetention {
  const texts = useMessages().retention;
  const queryClient = useQueryClient();
  const form = useRecordForm(channel, draftOf);
  const shorter = useShorterPeriod();
  const [checked, setChecked] = useState(false);

  const mutation = $api.useMutation("put", "/api/v1/spaces/{spaceId}/conversations/{conversationId}/retention", {
    onSuccess: (saved) => {
      form.adopt({ ...channel, ...saved });
      setChecked(false);
      onSaved(saved);
    },
    onError: async (error) => {
      const reloaded = onStale().catch(() => null);
      if (hasErrorCode(error, "precondition_failed")) {
        await reloaded;
      }
    },
  });

  const now = Date.now();
  const spaceKept = periodAt(space.retention?.channels, now);
  const kept = channelPeriodAt(channel.retention, space.retention?.channels, now);
  const chosen = parsePeriod(form.draft.period);
  const busy = mutation.isPending || shorter.asking;
  const conflictShown = hasErrorCode(mutation.error, "precondition_failed") && form.outdated;

  const clearError = () => {
    shorter.clearError();
    if (mutation.isError) {
      mutation.reset();
    }
  };
  const save = async (choice: PeriodChoice, done: string) => {
    clearError();
    const days = daysOf(choice, channel.retention, spaceKept, now);
    const sooner =
      days !== null && isShorter(days, kept.days)
        ? [{ scope: texts.ofChannel, days, count: () => countDueInChannel(queryClient, space.id, channel.id, days) }]
        : [];
    if (await shorter.confirm(sooner)) {
      mutation.mutate(
        {
          params: { path: { spaceId: space.id, conversationId: channel.id }, header: { "If-Match": form.etag } },
          body: choice.own ? choice : { own: false },
        },
        { onSuccess: () => toast.success(done, { testId: "toast-retention-saved" }) },
      );
    }
  };

  const own = channel.retention;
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
    kept,
    space: spaceKept,
    invalid: checked && chosen === null,
    submit: (event) => {
      event.preventDefault();
      if (busy || !form.dirty || form.outdated) {
        return;
      }
      setChecked(true);
      if (chosen !== null) {
        void save(chosen, texts.saved);
      }
    },
    takeBack:
      own != null && isOwnChangeAhead(own, now)
        ? () => {
            if (!busy && !form.dirty) {
              void save(choiceBefore(own), texts.takenBack);
            }
          }
        : null,
    busy,
    error: shorter.error ?? (mutation.isError && !conflictShown ? mutation.error : null),
  };
}
