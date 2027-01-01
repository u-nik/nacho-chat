import { FormField } from "@/components/form/form-field";
import { SaveBar } from "@/components/form/save-bar";
import { Section } from "@/components/layout/section";
import { SpaceIcon } from "@/components/space/space-icon";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ICON_INPUT_MAX_LENGTH, NAME_INPUT_MAX_LENGTH } from "@/constants/limits";
import {
  APPLICATION_SWITCHES,
  FORMULA_SWITCHES,
  INVITATION_SWITCHES,
  MESSAGE_SWITCHES,
  SEARCH_LANGUAGES,
  SELF_DELETING_SWITCHES,
} from "@/constants/space";
import { publicConfig } from "@/lib/public-config";
import { useMessages } from "@/messages";
import { SettingSwitches } from "./setting-switches";
import { SpacePicture } from "./space-picture";
import { useSpaceSettingsForm } from "./use-space-settings-form";

// A Space's name, icon, switches and search language, saved as one form.
export function SpaceSettingsForm({ spaceId, slug }: { spaceId: string; slug: string }) {
  const messages = useMessages();
  const {
    form,
    submit,
    busy,
    nameError,
    iconError,
    previewIcon,
    mayOpenToApplications,
    mayAllowSelfDeleting,
    mayAllowFormulas,
    error,
  } = useSpaceSettingsForm(spaceId);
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
                <SpaceIcon id={spaceId} name={form.draft.name} icon={previewIcon} />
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
        <Section title={texts.invitations}>
          <SettingSwitches
            keys={INVITATION_SWITCHES}
            values={form.draft}
            onChange={(key, checked) => form.setField(key, checked)}
          />
        </Section>
        {publicConfig.connectedApplications && (
          <Section title={texts.applications.title} description={texts.applications.text}>
            <SettingSwitches
              keys={APPLICATION_SWITCHES}
              values={form.draft}
              onChange={(key, checked) => form.setField(key, checked)}
              lock={mayOpenToApplications ? null : { text: texts.applications.ownersOnly, code: "owner" }}
            />
          </Section>
        )}
        <Section title={texts.messages}>
          <SettingSwitches
            keys={MESSAGE_SWITCHES.filter((key) => key !== "linkPreviews" || publicConfig.linkPreviews)}
            values={form.draft}
            onChange={(key, checked) => form.setField(key, checked)}
          />
        </Section>
        <Section title={texts.formulas.title} description={texts.formulas.text}>
          <SettingSwitches
            keys={FORMULA_SWITCHES}
            values={form.draft}
            onChange={(key, checked) => form.setField(key, checked)}
            lock={mayAllowFormulas ? null : { text: texts.applications.ownersOnly, code: "owner" }}
          />
        </Section>
        <Section title={texts.selfDeleting.title} description={texts.selfDeleting.text}>
          <SettingSwitches
            keys={SELF_DELETING_SWITCHES}
            values={form.draft}
            onChange={(key, checked) => form.setField(key, checked)}
            lock={mayAllowSelfDeleting ? null : { text: texts.applications.ownersOnly, code: "owner" }}
          />
        </Section>
        <Section title={texts.search.title}>
          <FormField label={texts.search.language} hint={texts.search.languageHint}>
            {(control) => (
              <div className="max-w-sm">
                <NativeSelect
                  {...control}
                  value={form.draft.searchLanguage}
                  onChange={(event) => {
                    // The value comes back as text; only one of the offered languages is accepted.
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
      <SaveBar form={form} busy={busy} error={error} testId="settings" />
    </form>
  );
}
