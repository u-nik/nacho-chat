import { ConflictNotice } from "@/components/form/conflict-notice";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Section } from "@/components/layout/section";
import { SpaceIcon } from "@/components/space/space-icon";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { ICON_INPUT_MAX_LENGTH, NAME_INPUT_MAX_LENGTH } from "@/constants/limits";
import { SEARCH_LANGUAGES, SETTING_SWITCHES } from "@/constants/space";
import { useMessages } from "@/messages";
import { SpacePicture } from "./space-picture";
import { useSpaceSettingsForm } from "./use-space-settings-form";

// Name, Icon, die Schalter und die Suchsprache eines Space, gespeichert als ein Formular.
export function SpaceSettingsForm({ spaceId, slug }: { spaceId: string; slug: string }) {
  const messages = useMessages();
  const { form, submit, busy, nameError, iconError, previewIcon, error } = useSpaceSettingsForm(spaceId);
  const texts = messages.settings;
  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-12"
      data-testid="space-settings-form"
      data-unsaved={form.dirty ? "" : undefined}
      data-etag={form.etag}
    >
      <fieldset disabled={busy} className="flex flex-col gap-12">
        <Section title={texts.general}>
          <FormField
            label={texts.name}
            error={nameError === null ? null : messages.fieldErrors[nameError]}
            errorCode={nameError}
            testId="settings-name"
          >
            {(control) => (
              <Input
                {...control}
                value={form.draft.name}
                onChange={(event) => form.setField("name", event.target.value)}
                maxLength={NAME_INPUT_MAX_LENGTH}
                autoComplete="off"
                className="max-w-sm"
                data-testid="settings-name"
              />
            )}
          </FormField>
          <FormField
            label={texts.icon}
            note={messages.common.optional}
            hint={messages.createSpace.iconHint}
            error={iconError === null ? null : messages.createSpace.iconInvalid}
            errorCode={iconError}
            testId="settings-icon"
          >
            {(control) => (
              <div className="flex items-center gap-2">
                <SpaceIcon name={form.draft.name} icon={previewIcon} />
                <Input
                  {...control}
                  value={form.draft.icon}
                  onChange={(event) => form.setField("icon", event.target.value)}
                  maxLength={ICON_INPUT_MAX_LENGTH}
                  autoComplete="off"
                  className="w-24"
                  data-testid="settings-icon"
                />
              </div>
            )}
          </FormField>
          <SpacePicture spaceId={spaceId} />
          <FormField label={texts.slug} hint={texts.slugHint}>
            {(control) => (
              <Input {...control} value={slug} readOnly className="max-w-sm font-mono" data-testid="settings-slug" />
            )}
          </FormField>
        </Section>
        <Section title={texts.rights}>
          <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
            {SETTING_SWITCHES.map((key) => (
              <li key={key} className="flex items-center justify-between gap-4 p-4">
                <div className="flex min-w-0 flex-col gap-1">
                  <Label htmlFor={`setting-${key}`}>{texts.switches[key].label}</Label>
                  <p id={`setting-${key}-hint`} className="text-caption text-muted">
                    {texts.switches[key].hint}
                  </p>
                </div>
                <Switch
                  id={`setting-${key}`}
                  aria-describedby={`setting-${key}-hint`}
                  checked={form.draft[key]}
                  onCheckedChange={(checked) => form.setField(key, checked)}
                  data-testid={`setting-${key}`}
                />
              </li>
            ))}
          </ul>
        </Section>
        <Section title={texts.search.title}>
          <FormField label={texts.search.language} hint={texts.search.languageHint}>
            {(control) => (
              <div className="max-w-sm">
                <NativeSelect
                  {...control}
                  value={form.draft.searchLanguage}
                  onChange={(event) => {
                    // Der Wert kommt als Text zurück; nur eine der angebotenen Sprachen wird übernommen.
                    const next = SEARCH_LANGUAGES.find((language) => language === event.target.value);
                    if (next !== undefined) {
                      form.setField("searchLanguage", next);
                    }
                  }}
                  data-testid="setting-searchLanguage"
                >
                  {SEARCH_LANGUAGES.map((language) => (
                    <option key={language} value={language}>
                      {texts.search.languages[language]}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            )}
          </FormField>
        </Section>
      </fieldset>
      <div className="flex flex-col gap-4">
        {/* Der Konflikt zeigt sich nach dem Klick auf „Speichern“; der Hinweis steht deshalb dort und nicht am Anfang des Formulars. */}
        {form.outdated && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
        {error !== null && <ErrorNote error={error} testId="settings-error" />}
        <div className="flex flex-wrap items-center gap-4">
          <SubmitButton
            busy={busy}
            disabled={!form.dirty || form.outdated}
            label={messages.common.save}
            busyLabel={messages.common.saving}
            data-testid="settings-save"
          />
          {form.dirty && (
            <p role="status" className="text-caption text-muted" data-testid="settings-unsaved">
              {messages.form.unsaved}
            </p>
          )}
        </div>
      </div>
    </form>
  );
}
