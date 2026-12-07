import { ConflictNotice } from "@/components/form/conflict-notice";
import { FormField } from "@/components/form/form-field";
import { SettingSwitch } from "@/components/form/setting-switch";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { NAME_INPUT_MAX_LENGTH } from "@/constants/limits";
import { useMessages } from "@/messages";
import type { LocaleSetting } from "@/types";
import { useProfileForm } from "./use-profile-form";

const LOCALE_SETTINGS = ["auto", "de", "en"] as const satisfies readonly LocaleSetting[];

// Name und Sprache des Accounts und die Wege, auf denen er benachrichtigt wird.
export function ProfileForm() {
  const messages = useMessages();
  const { form, submit, busy, nameError, error } = useProfileForm();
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
                  // Der Wert kommt als Text zurück; nur eine der angebotenen Einstellungen wird übernommen.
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
        </ul>
      </fieldset>
      <div className="flex flex-col gap-4">
        {/* Der Konflikt zeigt sich nach dem Klick auf „Speichern“; der Hinweis steht deshalb dort und nicht am Anfang des Formulars. */}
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
