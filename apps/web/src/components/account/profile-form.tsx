import { ConflictNotice } from "@/components/form/conflict-notice";
import { FormField } from "@/components/form/form-field";
import { SettingSwitch } from "@/components/form/setting-switch";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { NAME_INPUT_MAX_LENGTH } from "@/constants/limits";
import { LOCALES } from "@/lib/locale";
import { useMessages } from "@/messages";
import type { LocaleSetting } from "@/types";
import { useProfileForm } from "./use-profile-form";
import { WorkingHours } from "./working-hours";

const LOCALE_SETTINGS = ["auto", ...LOCALES] as const satisfies readonly LocaleSetting[];

// Name and language of the account, the ways in which it is notified and when.
export function ProfileForm() {
  const messages = useMessages();
  const { account, form, submit, busy, nameError, hoursErrors, error } = useProfileForm();
  const texts = messages.profile;
  const notify = messages.notify.profile;
  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-6"
      data-testid="profile-form"
      data-unsaved={form.dirty ? "" : undefined}
    >
      <fieldset disabled={busy} className="flex flex-col gap-4">
        <FormField
          label={texts.name}
          error={nameError === null ? null : messages.fieldErrors[nameError]}
          errorCode={nameError}
          testId="profile-name"
        >
          {(control) => (
            <Input
              {...control}
              value={form.draft.name}
              onChange={(event) => form.setField("name", event.target.value)}
              maxLength={NAME_INPUT_MAX_LENGTH}
              autoComplete="name"
              className="max-w-sm"
              data-testid="profile-name"
            />
          )}
        </FormField>
        <FormField label={texts.locale}>
          {(control) => (
            <div className="max-w-sm">
              <NativeSelect
                {...control}
                value={form.draft.locale}
                onChange={(event) => {
                  // The value comes back as text; only one of the offered settings is accepted.
                  const next = LOCALE_SETTINGS.find((setting) => setting === event.target.value);
                  if (next !== undefined) {
                    form.setField("locale", next);
                  }
                }}
                data-testid="profile-locale"
              >
                {LOCALE_SETTINGS.map((setting) => (
                  <option key={setting} value={setting}>
                    {texts.locales[setting]}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
        </FormField>
      </fieldset>
      <fieldset disabled={busy} className="flex flex-col gap-2" data-testid="profile-notifications">
        <legend className="pb-1 text-label">{notify.title}</legend>
        <p className="pb-2 text-caption text-muted">{notify.text}</p>
        <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
          <SettingSwitch
            label={notify.browser}
            hint={notify.browserHint}
            checked={form.draft.notifyBrowser}
            onCheckedChange={(next) => form.setField("notifyBrowser", next)}
            testId="profile-notify-browser"
          />
          <SettingSwitch
            label={notify.push}
            hint={notify.pushHint}
            checked={form.draft.notifyPush}
            onCheckedChange={(next) => form.setField("notifyPush", next)}
            testId="profile-notify-push"
          />
          <SettingSwitch
            label={notify.email}
            hint={notify.emailHint}
            checked={form.draft.notifyEmail}
            onCheckedChange={(next) => form.setField("notifyEmail", next)}
            testId="profile-notify-email"
          />
          <SettingSwitch
            label={notify.sound}
            hint={notify.soundHint}
            checked={form.draft.notifySound}
            onCheckedChange={(next) => form.setField("notifySound", next)}
            testId="profile-notify-sound"
          />
        </ul>
      </fieldset>
      {/* A pod of an earlier release does not know the settings. */}
      {account.showLocalTime !== undefined && (
        <fieldset disabled={busy} className="flex flex-col gap-2" data-testid="profile-shown">
          <legend className="pb-1 text-label">{texts.shown.title}</legend>
          <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
            <SettingSwitch
              label={texts.shown.localTime}
              hint={texts.shown.localTimeHint}
              checked={form.draft.showLocalTime}
              onCheckedChange={(next) => form.setField("showLocalTime", next)}
              testId="profile-show-local-time"
            />
            {account.showSeen !== undefined && (
              <SettingSwitch
                label={texts.shown.seen}
                hint={texts.shown.seenHint}
                checked={form.draft.showSeen}
                onCheckedChange={(next) => form.setField("showSeen", next)}
                testId="profile-show-seen"
              />
            )}
          </ul>
        </fieldset>
      )}
      {/* A pod of an earlier release knows no working hours. */}
      {account.workingHours !== undefined && (
        <WorkingHours account={account} form={form} errors={hoursErrors} busy={busy} />
      )}
      <div className="flex flex-col gap-4">
        {/* The conflict shows after the click on "Save"; the notice therefore sits there and not at the top of the
            form. */}
        {form.outdated && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
        {error !== null && <ErrorNote error={error} testId="profile-error" />}
        <div className="flex flex-wrap items-center gap-4">
          <SubmitButton
            busy={busy}
            disabled={!form.dirty || form.outdated}
            label={messages.common.save}
            busyLabel={messages.common.saving}
            data-testid="profile-save"
          />
          {form.dirty && (
            <p role="status" className="text-caption text-muted" data-testid="profile-unsaved">
              {messages.form.unsaved}
            </p>
          )}
        </div>
      </div>
    </form>
  );
}
