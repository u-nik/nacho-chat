import { useMemo } from "react";
import { FormField } from "@/components/form/form-field";
import { SettingSwitch } from "@/components/form/setting-switch";
import type { RecordForm } from "@/components/form/use-record-form";
import { WeekdayField } from "@/components/form/weekday-field";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { FieldErrorCode } from "@/lib/api/errors";
import { timeZoneName } from "@/lib/format";
import { automaticZone } from "@/lib/profile";
import { hoursSpan, otherZone } from "@/lib/quiet";
import { timeZoneOptions } from "@/lib/wallclock";
import { useMessages } from "@/messages";
import type { Account, ProfileDraft } from "@/types";

export type HoursErrors = Partial<Record<"timeZone" | "weekdays" | "from" | "to", FieldErrorCode>>;

interface WorkingHoursProps {
  account: Account;
  form: RecordForm<Account, ProfileDraft>;
  errors: HoursErrors;
  busy: boolean;
}

// When the person is notified (docs/specification.md 3.14): the working hours, outside of which the notifications are
// paused, and the time zone they go by. The zone follows the browser until the person picks one; if the browser is in
// another one then, the form says so and offers it.
export function WorkingHours({ account, form, errors, busy }: WorkingHoursProps) {
  const messages = useMessages();
  const texts = messages.notify.hours;
  const { draft, setField } = form;
  const browserZone = timeZoneName();
  const zones = useMemo(
    () => timeZoneOptions(Intl.supportedValuesOf("timeZone"), draft.timeZone || "UTC"),
    [draft.timeZone],
  );
  const span = hoursSpan({ from: draft.hoursFrom, to: draft.hoursTo });
  // What the form holds counts: whoever has just picked the browser's zone needs no notice any more.
  const chosen = draft.timeZone !== "";
  const other = otherZone({ timeZone: draft.timeZone, timeZoneChosen: chosen }, browserZone);
  const text = (code: FieldErrorCode | undefined, required: string) =>
    code === undefined ? null : code === "required" ? required : messages.fieldErrors[code];
  return (
    <fieldset disabled={busy} className="flex flex-col gap-4" data-testid="profile-hours">
      <legend className="pb-1 text-label">{texts.title}</legend>
      <p className="text-caption text-muted">{texts.text}</p>
      <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
        <SettingSwitch
          label={texts.enabled}
          hint={texts.enabledHint}
          checked={draft.hoursEnabled}
          onCheckedChange={(next) => setField("hoursEnabled", next)}
          testId="profile-hours-enabled"
        />
      </ul>
      {draft.hoursEnabled && (
        <>
          <WeekdayField
            label={texts.weekdays}
            weekdays={draft.hoursWeekdays}
            onChange={(next) => setField("hoursWeekdays", next)}
            error={text(errors.weekdays, texts.weekdaysRequired)}
            errorCode={errors.weekdays ?? null}
            testId="profile-hours-weekday"
          />
          <div className="flex flex-wrap gap-4">
            <FormField
              label={texts.from}
              error={text(errors.from, texts.timeRequired)}
              errorCode={errors.from ?? null}
              testId="profile-hours-from"
            >
              {(control) => (
                <Input
                  {...control}
                  type="time"
                  step={60}
                  value={draft.hoursFrom}
                  onChange={(event) => setField("hoursFrom", event.target.value)}
                  className="w-36"
                  data-testid="profile-hours-from"
                />
              )}
            </FormField>
            <FormField
              label={texts.to}
              hint={span === "same_day" ? undefined : texts.span[span]}
              error={text(errors.to, texts.timeRequired)}
              errorCode={errors.to ?? null}
              testId="profile-hours-to"
            >
              {(control) => (
                <Input
                  {...control}
                  type="time"
                  step={60}
                  value={draft.hoursTo}
                  onChange={(event) => setField("hoursTo", event.target.value)}
                  className="w-36"
                  data-testid="profile-hours-to"
                />
              )}
            </FormField>
          </div>
        </>
      )}
      <FormField
        label={texts.timeZone}
        hint={chosen ? texts.timeZoneHint : texts.timeZoneFollows}
        error={text(errors.timeZone, messages.fieldErrors.required)}
        errorCode={errors.timeZone ?? null}
        testId="profile-time-zone"
      >
        {(control) => (
          <div className="max-w-sm">
            <NativeSelect
              {...control}
              value={draft.timeZone}
              onChange={(event) => setField("timeZone", event.target.value)}
              data-testid="profile-time-zone"
              data-chosen={chosen}
            >
              {(account.timeZoneChosen !== true || !chosen) && (
                <option value="">{texts.automatic({ zone: automaticZone(account, form.changes, browserZone) })}</option>
              )}
              {zones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
      </FormField>
      {other !== null && (
        <Notice
          testId="profile-time-zone-differs"
          actions={
            <Button
              variant="secondary"
              onClick={() => setField("timeZone", browserZone)}
              data-testid="profile-time-zone-use"
            >
              {texts.takeBrowserZone({ zone: browserZone })}
            </Button>
          }
        >
          {texts.differs({ zone: browserZone })}
        </Notice>
      )}
    </fieldset>
  );
}
