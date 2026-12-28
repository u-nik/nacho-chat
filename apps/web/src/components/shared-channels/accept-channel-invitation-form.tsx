import { useChannelNameInput } from "@/components/channel/use-channel-name-input";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { MemberPicker } from "@/components/members/member-picker";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { CHANNEL_NAME_INPUT_MAX_LENGTH, LIMITS } from "@/constants/limits";
import { textWith } from "@/lib/texts";
import { useMessages } from "@/messages";
import type { Member, Space } from "@/types";
import type { AcceptChannelInvitationForm as Form } from "./use-accept-channel-invitation-form";

interface AcceptChannelInvitationFormProps {
  // The Spaces in which the person may accept (`acceptingSpaces`); at least one.
  spaces: readonly Space[];
  form: Form;
}

// The form of an invitation into a shared channel (3.27): the person's Space, the channel's name there, and the people of
// that Space who join besides them. Only active people join: no guests, bots or people of another Space.
export function AcceptChannelInvitationForm({ spaces, form }: AcceptChannelInvitationFormProps) {
  const messages = useMessages();
  const texts = messages.channelInvitation;
  const onNameChange = useChannelNameInput(form.setName);
  const lockOf = (member: Member) => {
    if (member.kind === "bot") {
      return texts.locks.bot;
    }
    return member.role === "guest" ? texts.locks.guest : null;
  };
  const max = LIMITS.sharedChannelPeoplePerRequest;
  return (
    <form
      onSubmit={form.submit}
      noValidate
      aria-label={texts.form}
      className="flex flex-col gap-6"
      data-testid="channel-invitation-form"
    >
      <fieldset disabled={form.busy} className="flex flex-col gap-4">
        <FormField
          label={texts.space}
          hint={texts.spaceHint}
          error={form.spaceError === null ? null : messages.fieldErrors[form.spaceError]}
          errorCode={form.spaceError}
          testId="channel-invitation-space"
        >
          {(control) => (
            <NativeSelect
              {...control}
              value={form.space?.id ?? ""}
              onChange={(event) => form.chooseSpace(event.target.value)}
              data-testid="channel-invitation-space"
            >
              {form.space === null && (
                <option value="" disabled>
                  {texts.spaceChoose}
                </option>
              )}
              {spaces.map((space) => (
                <option key={space.id} value={space.id} data-slug={space.slug}>
                  {space.name}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        <FormField
          label={texts.name}
          hint={messages.channel.nameHint}
          error={
            form.nameError === null
              ? null
              : textWith(messages.channel.nameErrors[form.nameError], { max: LIMITS.channelNameLength })
          }
          errorCode={form.nameError}
          testId="channel-invitation-name"
        >
          {(control) => (
            <Input
              {...control}
              value={form.name}
              onChange={onNameChange}
              maxLength={CHANNEL_NAME_INPUT_MAX_LENGTH}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              data-testid="channel-invitation-name"
            />
          )}
        </FormField>
      </fieldset>
      {form.space !== null && (
        <div className="flex flex-col gap-3" data-testid="channel-invitation-people">
          <div className="flex flex-col gap-1">
            <h2 className="text-label">{texts.people}</h2>
            <p className="text-caption text-muted">{texts.peopleHint({ max })}</p>
          </div>
          {/* A new Space is a new selection: the picker starts afresh with it. */}
          <MemberPicker
            key={form.space.id}
            space={form.space}
            selected={form.selected}
            onToggle={form.toggle}
            full={form.full}
            disabled={form.busy}
            none={texts.peopleNone}
            noneTestId="channel-invitation-people-none"
            lockOf={lockOf}
          />
          <p
            role="status"
            className="text-caption text-muted"
            data-testid="channel-invitation-people-count"
            data-count={form.selected.length}
            data-full={form.full}
          >
            {form.full ? texts.full({ max }) : texts.selected({ count: form.selected.length, max })}
          </p>
        </div>
      )}
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="channel-invitation-error"
          overrides={{
            limit_reached: messages.channel.create.limitReached({ perSpace: LIMITS.channelsPerSpace }),
            member_of_other_space: texts.nobodyJoins,
          }}
        />
      )}
      <div>
        <SubmitButton
          size="lg"
          busy={form.busy}
          label={texts.submit}
          busyLabel={texts.submitting}
          data-testid="channel-invitation-accept"
        />
      </div>
    </form>
  );
}
