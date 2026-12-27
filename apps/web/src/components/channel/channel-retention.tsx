import { useId } from "react";
import { ConflictNotice } from "@/components/form/conflict-notice";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { PeriodField } from "@/components/retention/period-field";
import { RetentionState } from "@/components/retention/retention-state";
import { useMessages } from "@/messages";
import type { ChannelRetention as Retention } from "./use-channel-retention";

interface ChannelRetentionProps {
  retention: Retention;
  // Without it, what surrounds the form names it already.
  titled: boolean;
}

// For owners: for how long a channel keeps its messages, as the Space sets it or with a period of its own (specification
// 3.35).
export function ChannelRetention({ retention, titled }: ChannelRetentionProps) {
  const messages = useMessages();
  const texts = messages.retention;
  const headingId = useId();
  const { form, kept, space, invalid, submit, takeBack, busy, error } = retention;
  return (
    <section
      aria-labelledby={titled ? headingId : undefined}
      className="flex flex-col gap-3"
      data-testid="channel-retention"
    >
      {titled && (
        <div className="flex flex-col gap-1">
          <h3 id={headingId} className="text-label">
            {texts.title}
          </h3>
          <p className="text-caption text-muted">{texts.channelText}</p>
        </div>
      )}
      <form
        onSubmit={submit}
        noValidate
        className="flex flex-col gap-3"
        data-testid="channel-retention-form"
        data-unsaved={form.dirty ? "" : undefined}
      >
        <fieldset disabled={busy} className="flex flex-col gap-2">
          <PeriodField
            label={texts.ofChannel}
            value={form.draft.period}
            onChange={(value) => form.setField("period", value)}
            space={space.days}
            invalid={invalid}
            testId="channel-retention-period"
          />
          <RetentionState
            kept={kept}
            disabled={busy || form.dirty}
            onTakeBack={takeBack}
            testId="channel-retention-state"
          />
        </fieldset>
        {form.outdated && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
        {error !== null && <ErrorNote error={error} testId="channel-retention-error" />}
        <div>
          <SubmitButton
            variant="secondary"
            busy={busy}
            disabled={!form.dirty || form.outdated}
            label={texts.set}
            busyLabel={messages.common.saving}
            data-testid="channel-retention-save"
          />
        </div>
      </form>
    </section>
  );
}
