import { FormField } from "@/components/form/form-field";
import { SettingSwitch } from "@/components/form/setting-switch";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CHANNEL_NAME_INPUT_MAX_LENGTH, CHANNEL_TOPIC_INPUT_MAX_LENGTH, LIMITS } from "@/constants/limits";
import { textWith } from "@/lib/texts";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { useChannelNameInput } from "./use-channel-name-input";
import { useCreateChannelForm } from "./use-create-channel-form";

// The content of the "Create channel" dialog; it lives only while the dialog is open.
export function CreateChannelForm({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.channel;
  const form = useCreateChannelForm(space);
  const { draft, setField, topicError, descriptionError } = form;
  const onNameChange = useChannelNameInput((name) => setField("name", name));
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="create-channel-form">
      <fieldset disabled={form.busy} className="flex flex-col gap-4">
        <FormField
          label={texts.name}
          hint={texts.nameHint}
          error={
            form.nameError === null
              ? null
              : textWith(texts.nameErrors[form.nameError], { max: LIMITS.channelNameLength })
          }
          errorCode={form.nameError}
          testId="channel-name-input"
        >
          {(control) => (
            <Input
              {...control}
              value={draft.name}
              onChange={onNameChange}
              placeholder={texts.create.namePlaceholder}
              maxLength={CHANNEL_NAME_INPUT_MAX_LENGTH}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              data-testid="channel-name-input"
            />
          )}
        </FormField>
        <ul className="flex flex-col rounded-surface border border-border">
          <SettingSwitch
            label={texts.private}
            hint={texts.create.privateHint}
            lock={null}
            lockCode={null}
            checked={draft.private}
            onCheckedChange={(next) => setField("private", next)}
            testId="channel-private"
          />
        </ul>
        <FormField
          label={texts.topic}
          note={messages.common.optional}
          hint={texts.topicHint}
          error={
            topicError === null
              ? null
              : topicError === "too_long"
                ? texts.tooLong({ max: LIMITS.channelTopicLength })
                : messages.fieldErrors[topicError]
          }
          errorCode={topicError}
          testId="channel-topic-input"
        >
          {(control) => (
            <Input
              {...control}
              value={draft.topic}
              onChange={(event) => setField("topic", event.target.value)}
              maxLength={CHANNEL_TOPIC_INPUT_MAX_LENGTH}
              autoComplete="off"
              data-testid="channel-topic-input"
            />
          )}
        </FormField>
        <FormField
          label={texts.description}
          note={messages.common.optional}
          hint={texts.descriptionHint}
          error={
            descriptionError === null
              ? null
              : descriptionError === "too_long"
                ? texts.tooLong({ max: LIMITS.channelDescriptionLength })
                : messages.fieldErrors[descriptionError]
          }
          errorCode={descriptionError}
          testId="channel-description-input"
        >
          {(control) => (
            // No length limit on the field: the server counts the text without the whitespace it removes.
            <Textarea
              {...control}
              value={draft.description}
              onChange={(event) => setField("description", event.target.value)}
              rows={3}
              data-testid="channel-description-input"
            />
          )}
        </FormField>
      </fieldset>
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="create-channel-error"
          overrides={{ limit_reached: texts.create.limitReached({ perSpace: LIMITS.channelsPerSpace }) }}
        />
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={form.busy}
          label={texts.create.submit}
          busyLabel={texts.create.submitting}
          data-testid="create-channel-submit"
        />
      </DialogFooter>
    </form>
  );
}
