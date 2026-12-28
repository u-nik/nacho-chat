import { ConflictNotice } from "@/components/form/conflict-notice";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Section } from "@/components/layout/section";
import { PeriodField } from "@/components/retention/period-field";
import { RetentionState } from "@/components/retention/retention-state";
import { LIMITS } from "@/constants/limits";
import { BACKUP_MAX_DAYS } from "@/constants/retention";
import { useMessages } from "@/messages";
import { PrivateChannelRetention } from "./private-channel-retention";
import { RETENTION_SCOPES, useSpaceRetention } from "./use-space-retention";

// For Owners: after how many days the Space deletes messages (specification 3.35), in channels and in direct messages, and
// the periods of private channels they do not belong to. A channel they see has its own in its settings.
export function SpaceRetention({ spaceId }: { spaceId: string }) {
  const messages = useMessages();
  const texts = messages.retention;
  const { space, form, kept, invalid, submit, takeBack, busy, error } = useSpaceRetention(spaceId);
  // A pod of the previous release does not know the setting.
  if (space.retention === undefined) {
    return null;
  }
  return (
    <Section title={texts.title} description={texts.text} testId="space-retention">
      <form
        onSubmit={submit}
        noValidate
        className="flex flex-col gap-4"
        data-testid="retention-form"
        data-unsaved={form.dirty ? "" : undefined}
      >
        <fieldset disabled={busy} className="flex flex-col gap-6">
          {RETENTION_SCOPES.map((scope) => (
            <div key={scope} className="flex flex-col gap-2">
              <PeriodField
                label={texts[scope]}
                value={form.draft[scope]}
                onChange={(value) => form.setField(scope, value)}
                invalid={invalid[scope]}
                testId={`retention-${scope}`}
              />
              <RetentionState
                kept={kept[scope]}
                disabled={busy || form.dirty}
                onTakeBack={() => takeBack(scope)}
                testId={`retention-${scope}-state`}
              />
            </div>
          ))}
        </fieldset>
        {form.outdated && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
        {error !== null && <ErrorNote error={error} testId="retention-error" />}
        <div className="flex flex-wrap items-center gap-4">
          <SubmitButton
            busy={busy}
            disabled={!form.dirty || form.outdated}
            label={texts.set}
            busyLabel={messages.common.saving}
            data-testid="retention-save"
          />
          {form.dirty && (
            <p role="status" className="text-caption text-muted" data-testid="retention-unsaved">
              {messages.form.unsaved}
            </p>
          )}
        </div>
      </form>
      <p className="max-w-prose text-caption text-muted" data-testid="retention-traces">
        {texts.traces({ fileDays: LIMITS.deletedFileDays, backupDays: BACKUP_MAX_DAYS })}
      </p>
      <PrivateChannelRetention space={space} />
    </Section>
  );
}
