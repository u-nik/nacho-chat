import { ConflictNotice } from "@/components/form/conflict-notice";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CHANNEL_NAME_INPUT_MAX_LENGTH, CHANNEL_TOPIC_INPUT_MAX_LENGTH, LIMITS } from "@/constants/limits";
import type { ChannelField } from "@/lib/channels";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ChannelSwitch } from "./channel-switch";
import type { ChannelActions } from "./use-channel-actions";
import { useChannelNameInput } from "./use-channel-name-input";
import { useChannelSettingsForm } from "./use-channel-settings-form";

interface ChannelSettingsFormProps {
  space: Space;
  conversation: Conversation;
  actions: ChannelActions;
}

// Der Inhalt des Dialogs zu einem Channel: seine Angaben und Eigenschaften. Wer nichts ändern darf, sieht sie nur.
export function ChannelSettingsForm({ space, conversation, actions }: ChannelSettingsFormProps) {
  const messages = useMessages();
  const texts = messages.channel;
  const settings = texts.settings;
  const { form, setField, locks, readOnly, submit, busy, nameError, topicError, descriptionError, error } =
    useChannelSettingsForm(space, conversation, actions);
  const { draft } = form;
  const onNameChange = useChannelNameInput((name) => setField("name", name));
  // Fehlt nur das Recht für alles, sagt es ein Satz am Anfang statt einer je Feld.
  const lockOf = (field: ChannelField) => {
    const lock = locks[field];
    return lock === null || (readOnly && lock === "right") ? null : settings.lock(field, lock);
  };
  const hintOf = (field: ChannelField, hint: string) => lockOf(field) ?? (locks[field] === null ? hint : undefined);
  // Der Haupt-Channel ist von selbst Standard-Channel.
  const standard = draft.default || draft.main;
  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-6"
      data-testid="channel-settings-form"
      data-unsaved={form.dirty ? "" : undefined}
      data-etag={form.etag}
      data-editable={!readOnly}
    >
      {readOnly && (
        <Notice testId="channel-settings-readonly">
          {draft.archived ? settings.readOnlyArchived : settings.readOnly}
        </Notice>
      )}
      <fieldset disabled={busy} className="flex flex-col gap-4">
        <FormField
          label={texts.name}
          hint={hintOf("name", texts.nameHint)}
          error={nameError === null ? null : texts.nameErrors(LIMITS.channelNameLength)[nameError]}
          errorCode={nameError}
          testId="channel-settings-name"
        >
          {(control) => (
            <Input
              {...control}
              value={draft.name}
              onChange={onNameChange}
              readOnly={locks.name !== null}
              maxLength={CHANNEL_NAME_INPUT_MAX_LENGTH}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              data-testid="channel-settings-name"
            />
          )}
        </FormField>
        <FormField
          label={texts.topic}
          note={locks.topic === null ? messages.common.optional : undefined}
          hint={hintOf("topic", texts.topicHint)}
          error={
            topicError === null
              ? null
              : topicError === "too_long"
                ? texts.tooLong(LIMITS.channelTopicLength)
                : messages.fieldErrors[topicError]
          }
          errorCode={topicError}
          testId="channel-settings-topic"
        >
          {(control) => (
            <Input
              {...control}
              value={draft.topic}
              onChange={(event) => setField("topic", event.target.value)}
              readOnly={locks.topic !== null}
              maxLength={CHANNEL_TOPIC_INPUT_MAX_LENGTH}
              autoComplete="off"
              data-testid="channel-settings-topic"
            />
          )}
        </FormField>
        <FormField
          label={texts.description}
          note={locks.description === null ? messages.common.optional : undefined}
          hint={hintOf("description", texts.descriptionHint)}
          error={
            descriptionError === null
              ? null
              : descriptionError === "too_long"
                ? texts.tooLong(LIMITS.channelDescriptionLength)
                : messages.fieldErrors[descriptionError]
          }
          errorCode={descriptionError}
          testId="channel-settings-description"
        >
          {(control) => (
            // Keine Längengrenze am Feld: Der Server zählt den Text ohne den Leerraum, den er entfernt.
            <Textarea
              {...control}
              value={draft.description}
              onChange={(event) => setField("description", event.target.value)}
              readOnly={locks.description !== null}
              rows={3}
              data-testid="channel-settings-description"
            />
          )}
        </FormField>
      </fieldset>
      <fieldset disabled={busy} className="flex flex-col gap-2">
        <legend className="pb-2 text-label">{settings.properties}</legend>
        <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
          <ChannelSwitch
            label={texts.private}
            hint={settings.privateHint}
            lock={lockOf("private")}
            lockCode={locks.private}
            checked={draft.private}
            onCheckedChange={(next) => setField("private", next)}
            testId="channel-setting-private"
          />
          <ChannelSwitch
            label={settings.default}
            hint={settings.defaultHint}
            lock={lockOf("default")}
            lockCode={locks.default}
            checked={standard}
            onCheckedChange={(next) => setField("default", next)}
            testId="channel-setting-default"
          />
          {/* Nur beim Schritt zum Standard-Channel: Der Server nimmt die Angabe sonst nicht an. */}
          {form.changes.default === true && !draft.main && (
            <ChannelSwitch
              label={settings.addExistingMembers}
              hint={settings.addExistingMembersHint}
              lock={null}
              lockCode={null}
              checked={draft.addExistingMembers}
              onCheckedChange={(next) => setField("addExistingMembers", next)}
              testId="channel-setting-addExistingMembers"
            />
          )}
          <ChannelSwitch
            label={settings.main}
            hint={settings.mainHint}
            lock={lockOf("main")}
            lockCode={locks.main}
            checked={draft.main}
            onCheckedChange={(next) => setField("main", next)}
            testId="channel-setting-main"
          />
          <ChannelSwitch
            label={settings.archived}
            hint={settings.archivedHint}
            lock={lockOf("archived")}
            lockCode={locks.archived}
            checked={draft.archived}
            onCheckedChange={(next) => setField("archived", next)}
            testId="channel-setting-archived"
          />
        </ul>
      </fieldset>
      <div className="flex flex-col gap-4">
        {/* Der Konflikt zeigt sich, sobald der neuere Stand eintrifft, spätestens nach dem Klick auf „Speichern“; der Hinweis steht deshalb dort. */}
        {form.outdated && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
        {error !== null && <ErrorNote error={error} testId="channel-settings-error" />}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="secondary" disabled={busy} data-testid="channel-settings-close">
              {readOnly ? messages.common.close : messages.common.cancel}
            </Button>
          </DialogClose>
          {!readOnly && (
            <SubmitButton
              busy={busy}
              disabled={!form.dirty || form.outdated}
              label={messages.common.save}
              busyLabel={messages.common.saving}
              data-testid="channel-settings-save"
            />
          )}
        </DialogFooter>
      </div>
    </form>
  );
}
