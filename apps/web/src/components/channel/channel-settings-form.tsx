import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef } from "react";
import { ConflictNotice } from "@/components/form/conflict-notice";
import { FormField } from "@/components/form/form-field";
import { SettingSwitch } from "@/components/form/setting-switch";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { RetentionLine } from "@/components/retention/retention-line";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { bringRefusalIntoView } from "@/components/ui/use-refusal-in-view";
import { CHANNEL_NAME_INPUT_MAX_LENGTH, CHANNEL_TOPIC_INPUT_MAX_LENGTH, LIMITS } from "@/constants/limits";
import type { ChannelTab } from "@/lib/channel-dialog";
import { type ChannelField, canNamePosters, channelLockText, channelRights } from "@/lib/channels";
import { canSetRetention } from "@/lib/permissions";
import { adoptConversation, reloadConversation } from "@/lib/queries/sync";
import { sharingOffer } from "@/lib/shared-channels";
import { textWith } from "@/lib/texts";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { ChannelPosters } from "./channel-posters";
import { ChannelRetention } from "./channel-retention";
import { ChannelSharing } from "./channel-sharing";
import { useChannelNameInput } from "./use-channel-name-input";
import { useChannelPosters } from "./use-channel-posters";
import { useChannelRetention } from "./use-channel-retention";
import { type ChannelTextField, useChannelSettingsForm } from "./use-channel-settings-form";
import { useChannelSharing } from "./use-channel-sharing";

interface ChannelSettingsFormProps {
  space: Space;
  conversation: Conversation;
  // The tab the dialog shows; on one that is not of this form, it keeps its input out of sight.
  tab: ChannelTab;
  onTab: (tab: ChannelTab) => void;
}

// The tabs "Info" and "Settings" of a channel's dialog: its details and properties, who may post where only certain
// people may (3.5), for how long it keeps its messages (3.35), and for whoever shares channels sharing it with another
// Space (3.27). Whoever may not change anything only sees them. Details and properties are one form with one "Save" for
// both tabs. The names, retention and sharing stay outside of it: their fields and buttons neither submit it nor take
// part in saving.
export function ChannelSettingsForm({ space, conversation, tab, onTab }: ChannelSettingsFormProps) {
  const messages = useMessages();
  const texts = messages.channel;
  const settings = texts.settings;
  const offer = sharingOffer(space, conversation);
  const sharing = useChannelSharing(space, conversation, offer);
  const posters = useChannelPosters(space, conversation);
  const ticked = posters.chosen !== null && posters.chosen.length > 0;
  const queryClient = useQueryClient();
  const retention = useChannelRetention(space, conversation, {
    onSaved: (state) => adoptConversation(queryClient, space.id, { ...conversation, ...state }),
    onStale: () => reloadConversation(queryClient, space.id, conversation.id),
  });
  const alongside = { dirty: sharing.unconfirmed || retention.form.dirty, busy: sharing.busy || retention.busy };
  const {
    form,
    setField,
    locks,
    readOnly,
    submit,
    busy,
    nameError,
    topicError,
    descriptionError,
    error,
    refused,
    clearRefused,
  } = useChannelSettingsForm(
    space,
    conversation,
    alongside,
    // Whoever is ticked under "Who may post" but not added yet is named with "Save" as well, and first.
    { dirty: ticked, busy: posters.busy, run: posters.add },
  );
  const formId = useId();
  // "Save" is on both tabs and may refuse a field of the other one: the dialog changes to it, then the field gets the
  // focus. While the form is still being saved, the field cannot take it. What else has gone wrong stands on both, and
  // whoever has gone on to a third tab meanwhile is led back to it.
  const fields = useRef<Partial<Record<ChannelTextField, HTMLElement | null>>>({});
  const note = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refused === null || busy) {
      return;
    }
    if (refused === "form") {
      if (tab !== "info" && tab !== "settings") {
        onTab("settings");
        return;
      }
      if (note.current !== null) {
        bringRefusalIntoView(note.current);
      }
      clearRefused();
      return;
    }
    if (tab !== "info") {
      onTab("info");
      return;
    }
    fields.current[refused]?.focus();
    clearRefused();
  }, [refused, busy, tab, onTab, clearRefused]);
  const { draft } = form;
  const editable = canNamePosters(channelRights(space, conversation), conversation);
  // Whoever is ticked goes with the choice: neither "Save" nor closing the dialog is about people nobody sees any more.
  if (posters.chosen !== null && !(editable && draft.postingRestricted)) {
    posters.choose(null);
  }
  const onNameChange = useChannelNameInput((name) => setField("name", name));
  // If only the permission for everything is missing, one sentence at the top says so instead of one per field.
  const lockOf = (field: ChannelField) => {
    const lock = locks[field];
    return lock === null || (readOnly && lock === "right") ? null : channelLockText(settings.lock, field, lock);
  };
  const hintOf = (field: ChannelField, hint: string) => lockOf(field) ?? (locks[field] === null ? hint : undefined);
  // The main channel is a default channel by itself.
  const standard = draft.default || draft.main;
  return (
    <div className="flex flex-1 flex-col gap-6">
      {readOnly && (
        <Notice testId="channel-settings-readonly">
          {draft.archived ? settings.readOnlyArchived : settings.readOnly}
        </Notice>
      )}
      <TabsContent value="info" forceMount tabIndex={-1} className="data-[state=inactive]:hidden">
        <form
          id={formId}
          onSubmit={submit}
          noValidate
          data-testid="channel-settings-form"
          data-unsaved={form.dirty ? "" : undefined}
          data-etag={form.etag}
          data-editable={!readOnly}
        >
          <fieldset disabled={busy} className="flex flex-col gap-4">
            <FormField
              label={texts.name}
              hint={hintOf("name", texts.nameHint)}
              error={
                nameError === null ? null : textWith(texts.nameErrors[nameError], { max: LIMITS.channelNameLength })
              }
              errorCode={nameError}
              testId="channel-settings-name"
            >
              {(control) => (
                <Input
                  {...control}
                  ref={(element) => {
                    fields.current.name = element;
                  }}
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
                    ? texts.tooLong({ max: LIMITS.channelTopicLength })
                    : messages.fieldErrors[topicError]
              }
              errorCode={topicError}
              testId="channel-settings-topic"
            >
              {(control) => (
                <Input
                  {...control}
                  ref={(element) => {
                    fields.current.topic = element;
                  }}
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
                    ? texts.tooLong({ max: LIMITS.channelDescriptionLength })
                    : messages.fieldErrors[descriptionError]
              }
              errorCode={descriptionError}
              testId="channel-settings-description"
            >
              {(control) => (
                // No length limit on the field: the server counts the text without the whitespace it removes.
                <Textarea
                  {...control}
                  ref={(element) => {
                    fields.current.description = element;
                  }}
                  value={draft.description}
                  onChange={(event) => setField("description", event.target.value)}
                  readOnly={locks.description !== null}
                  rows={3}
                  data-testid="channel-settings-description"
                />
              )}
            </FormField>
          </fieldset>
        </form>
      </TabsContent>
      <TabsContent
        value="settings"
        forceMount
        tabIndex={-1}
        className="flex flex-col gap-6 data-[state=inactive]:hidden"
      >
        <fieldset disabled={busy} className="flex flex-col gap-2">
          <legend className="pb-2 text-label">{settings.properties}</legend>
          <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
            <SettingSwitch
              label={texts.private}
              hint={settings.privateHint}
              lock={lockOf("private")}
              lockCode={locks.private}
              checked={draft.private}
              onCheckedChange={(next) => setField("private", next)}
              testId="channel-setting-private"
            />
            <SettingSwitch
              label={settings.default}
              hint={settings.defaultHint}
              lock={lockOf("default")}
              lockCode={locks.default}
              checked={standard}
              onCheckedChange={(next) => setField("default", next)}
              testId="channel-setting-default"
            />
            {/* When the channel is being made a default channel, and as long as that choice stands, even if the channel
              has meanwhile become one without the person's doing. */}
            {draft.default && !draft.main && (form.changes.default === true || draft.addExistingMembers) && (
              <SettingSwitch
                label={settings.addExistingMembers}
                hint={settings.addExistingMembersHint}
                lock={null}
                lockCode={null}
                checked={draft.addExistingMembers}
                onCheckedChange={(next) => setField("addExistingMembers", next)}
                testId="channel-setting-addExistingMembers"
              />
            )}
            <SettingSwitch
              label={settings.main}
              hint={settings.mainHint}
              lock={lockOf("main")}
              lockCode={locks.main}
              checked={draft.main}
              onCheckedChange={(next) => setField("main", next)}
              testId="channel-setting-main"
            />
            <SettingSwitch
              label={settings.posting}
              hint={settings.postingHint}
              lock={lockOf("postingRestricted")}
              lockCode={locks.postingRestricted}
              checked={draft.postingRestricted}
              onCheckedChange={(next) => setField("postingRestricted", next)}
              testId="channel-setting-postingRestricted"
            />
            {draft.postingRestricted && (
              <SettingSwitch
                label={settings.replies}
                hint={settings.repliesHint}
                lock={lockOf("repliesRestricted")}
                lockCode={locks.repliesRestricted}
                checked={!draft.repliesRestricted}
                onCheckedChange={(next) => setField("repliesRestricted", !next)}
                testId="channel-setting-replies"
              />
            )}
            <SettingSwitch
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
        {/* As soon as the switch is on, also before it is saved: whoever is to go on writing is named first. A name taken
          back, "Add people" and its choice go with the button that has focus; the keeper stays as long as the dialog,
          which otherwise takes the focus first. */}
        <FocusKeeper className="empty:hidden">
          {draft.postingRestricted && (
            <ChannelPosters
              space={space}
              conversation={conversation}
              editable={editable}
              // While the form is being saved, nobody is chosen any more.
              posters={{ ...posters, busy: posters.busy || busy }}
            />
          )}
        </FocusKeeper>
        {canSetRetention(space.membership.role) && conversation.retention !== undefined ? (
          <ChannelRetention retention={retention} titled />
        ) : (
          <RetentionLine space={space} conversation={conversation} testId="channel-settings-retention" />
        )}
        {offer !== "absent" && <ChannelSharing conversation={conversation} offer={offer} sharing={sharing} />}
      </TabsContent>
      {/* The conflict shows as soon as the newer state arrives, at the latest after the click on "Save"; the notice
          therefore sits there, and so does what went wrong with it: in view on either tab, wherever its content stands. */}
      <DialogFooter
        note={
          (error !== null || form.outdated) && (
            <div ref={note} className="flex flex-col gap-4">
              {error !== null && <ErrorNote error={error} testId="channel-settings-error" />}
              {form.outdated && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}
            </div>
          )
        }
      >
        <DialogClose asChild>
          <Button variant="secondary" disabled={busy} data-testid="channel-settings-close">
            {readOnly ? messages.common.close : messages.common.cancel}
          </Button>
        </DialogClose>
        {!readOnly && (
          <SubmitButton
            form={formId}
            busy={busy}
            disabled={(!form.dirty && !ticked) || form.outdated || (posters.busy && !busy)}
            label={messages.common.save}
            busyLabel={messages.common.saving}
            data-testid="channel-settings-save"
          />
        )}
      </DialogFooter>
    </div>
  );
}
