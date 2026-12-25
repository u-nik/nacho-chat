import { Send, Smile } from "lucide-react";
import { type DragEvent, useId, useRef, useState } from "react";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { EmojiPicker } from "@/components/emoji/emoji-picker";
import { ErrorNote } from "@/components/layout/error-note";
import { useWideLayout } from "@/components/layout/use-wide-layout";
import { Button } from "@/components/ui/button";
import { PopoverAnchor } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { StartFormDialog } from "@/components/workflows/start-form-dialog";
import { StartWorkflowMenu } from "@/components/workflows/start-workflow-menu";
import { useStartWorkflow } from "@/components/workflows/use-start-workflow";
import { useStartableWorkflows } from "@/components/workflows/use-startable-workflows";
import { isChannel, isOwnChat } from "@/lib/conversations";
import { channelWorkflowRights } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { ChannelWorkflow, Conversation, Space } from "@/types";
import { AlsoInConversation } from "./also-in-conversation";
import { AttachButton } from "./attach-button";
import { CharacterCounter } from "./character-counter";
import { CommandReply } from "./command-reply";
import { FormatToolbar } from "./format-toolbar";
import { ModeToggle } from "./mode-toggle";
import { PendingAttachments } from "./pending-attachments";
import { RefusedFiles } from "./refused-files";
import { RichTextField } from "./rich-text-field";
import { ScheduleDialog } from "./schedule-dialog";
import { ScheduledNotice } from "./scheduled-notice";
import { SendLaterMenu } from "./send-later-menu";
import { sendLook } from "./send-look";
import { SuggestionPopover } from "./suggestion-popover";
import { TypingNotice } from "./typing-notice";
import { useComposer } from "./use-composer";
import { useScheduleErrorTexts } from "./use-schedule-error-texts";

interface ComposerProps {
  space: Space;
  conversation: Conversation;
  // The thread that the composer replies in; without it, the composer writes into the conversation.
  threadRootId?: string | null;
}

function carriesFiles(event: DragEvent): boolean {
  return event.dataTransfer.types.includes("Files");
}

// The composer below the history or below a thread: a rich-text field with its toolbar, or, as the account chooses, a
// text field with Markdown (specification 3.7). `@`, `#`, `:` and a `/` at the start open suggestion lists. Files are added through the paper clip, by dropping them on the field or by pasting. It stays
// usable without a connection; whatever is sent then appears in the history as pending or failed. Next to the send
// button, "Send later" schedules the message instead; next to the paper clip, the lightning starts a workflow.
export function Composer({ space, conversation, threadRootId = null }: ComposerProps) {
  const messages = useMessages();
  const texts = messages.composer;
  const id = useId();
  const labelId = `${id}-label`;
  const hintId = `${id}-hint`;
  const counterId = `${id}-counter`;
  const name = useConversationName(space)(conversation);
  const ownChat = isOwnChat(conversation);
  const label =
    threadRootId !== null
      ? messages.thread.composer
      : isChannel(conversation)
        ? texts.channelLabel(name)
        : ownChat
          ? messages.conversation.own.composer
          : texts.label(name);
  // Whoever goes on writing has seen what the last start of a workflow failed on.
  const composer = useComposer(space, conversation, threadRootId, () => dismissStart());
  const workflow = useStartWorkflow(space, conversation.id);
  const formStart = useStartWorkflow(space, conversation.id);
  // Workflows start in a channel the person belongs to, not in a thread or a direct message, and not for a guest (3.25).
  const offersWorkflows =
    threadRootId === null && channelWorkflowRights(space.membership.role, space.settings, conversation).see;
  const startable = useStartableWorkflows(space, conversation.id, offersWorkflows);
  // A workflow that begins with a form starts from its dialog.
  const [formFor, setFormFor] = useState<ChannelWorkflow | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const dismissStart = () => {
    if (workflow.error != null) {
      workflow.dismiss();
    }
  };
  const { remaining, suggestions, command, attachments, schedule, locked, rich, mode } = composer;
  const richShown = rich.controller !== null;
  const tooLong = remaining !== null && remaining < 0;
  const inThread = threadRootId !== null;
  const scheduleErrorTexts = useScheduleErrorTexts(schedule.error, inThread);
  // "Custom time …" is open; its errors show in the dialog, not below the field.
  const [picking, setPicking] = useState(false);
  // The dialog closes after scheduling: work continues in the emptied field.
  const scheduled = useRef(false);
  const focusInput = composer.focus;
  // A file is hovering over the field.
  const [dragging, setDragging] = useState(false);
  // In a narrow window the suggestion list rises from the composer as a sheet over the history, the width of the
  // column; next to it, it is a popover at the caret's line.
  const sheet = !useWideLayout();
  // There the placeholder is short, so that it fits on one line; the label keeps the name. That of the person's own chat
  // is short anyway.
  const placeholder =
    sheet && threadRootId === null && !ownChat
      ? // Next to the lightning the field is narrower still.
        startable.workflows.length > 0 || startable.error !== null
        ? texts.placeholderShort
        : texts.placeholderNarrow
      : label;
  return (
    <>
      <form
        className="relative flex shrink-0 flex-col gap-1 px-4 pt-1 pb-4 data-[dragging=true]:bg-surface-raised md:px-6 md:pb-6"
        onSubmit={(event) => {
          event.preventDefault();
          dismissStart();
          composer.submit();
        }}
        onDragOver={(event) => {
          if (carriesFiles(event)) {
            event.preventDefault();
            event.dataTransfer.dropEffect = locked ? "none" : "copy";
            setDragging(!locked);
          }
        }}
        onDragLeave={(event) => {
          // The pointer leaves the field, not just one of its parts.
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
            setDragging(false);
          }
        }}
        onDrop={(event) => {
          if (carriesFiles(event)) {
            event.preventDefault();
            setDragging(false);
            if (!locked) {
              attachments.add([...event.dataTransfer.files]);
            }
          }
        }}
        data-testid="composer"
        data-thread={threadRootId !== null}
        data-broadcast={composer.broadcast}
        data-dragging={dragging}
        data-workflows={offersWorkflows ? (startable.settled ? "settled" : "pending") : undefined}
      >
        {!inThread && <ScheduledNotice space={space} conversationId={conversation.id} />}
        <TypingNotice
          place={{ spaceId: space.id, conversationId: conversation.id, threadRootId }}
          ownMemberId={space.membership.memberId}
        />
        {command.reply !== null && (
          <CommandReply space={space} reply={command.reply} onDismiss={command.dismissReply} />
        )}
        {command.error != null && (
          <ErrorNote
            error={command.error}
            overrides={{ invalid_request: texts.command.failed }}
            testId="composer-command-error"
          />
        )}
        {workflow.error != null && <ErrorNote error={workflow.error} testId="composer-workflow-error" />}
        {schedule.error != null && !picking && (
          <ErrorNote error={schedule.error} overrides={scheduleErrorTexts} testId="composer-schedule-error" />
        )}
        {dragging && (
          <p className="text-caption text-muted" data-testid="composer-drop-hint">
            {messages.files.dropHere}
          </p>
        )}
        <RefusedFiles refused={attachments.refused} onDismiss={attachments.dismissRefused} />
        <PendingAttachments
          items={attachments.items}
          locked={locked}
          onRetry={attachments.retry}
          onRemove={attachments.remove}
        />
        <SuggestionPopover
          suggestions={suggestions}
          fieldElement={composer.fieldElement}
          onIds={composer.onIds}
          side="top"
          sheet={sheet}
        >
          {/* One floating box: focus in the field rings it; a too-long text marks it (the field has no border). */}
          <div
            className="focus-box flex flex-col gap-1 rounded-surface border border-control bg-surface p-1 shadow-raised has-aria-invalid:border-danger data-[locked=true]:bg-surface-raised"
            data-testid="composer-box"
            data-locked={locked}
            data-field={richShown ? "rich" : "text"}
          >
            {inThread && (
              <AlsoInConversation
                channel={isChannel(conversation) ? name : null}
                checked={composer.also.checked}
                disabled={composer.also.disabled}
                onChange={composer.also.change}
              />
            )}
            {richShown && (
              <FormatToolbar
                field={rich}
                locked={locked}
                end={<ModeToggle setting={mode} field={rich} size="icon" testId="composer-mode" />}
                testId="composer-toolbar"
              />
            )}
            <div className="flex items-end gap-1">
              <AttachButton disabled={locked} onFiles={attachments.add} />
              {offersWorkflows && (
                <StartWorkflowMenu
                  workflows={startable.workflows}
                  error={startable.error}
                  onRetry={startable.retry}
                  disabled={workflow.running}
                  onStart={(picked) => {
                    if (picked.form != null) {
                      // Every opening starts without what the last one went through or failed on.
                      formStart.dismiss();
                      setFormFor(picked);
                      setFormOpen(true);
                      return;
                    }
                    workflow.start(picked);
                  }}
                  onPicked={focusInput}
                />
              )}
              <label id={labelId} htmlFor={id} className="sr-only">
                {label}
              </label>
              <PopoverAnchor asChild>
                {/* No length limit on the field: the server counts the text without whitespace at the edges, the field
                would count it. */}
                {richShown ? (
                  <RichTextField
                    field={rich}
                    labelledBy={labelId}
                    describedBy={remaining === null ? hintId : `${hintId} ${counterId}`}
                    invalid={tooLong}
                    placeholder={placeholder}
                    locked={locked}
                    listProps={composer.listProps}
                    className="max-h-60 min-h-10 px-1 py-2 text-body pointer-coarse:min-h-touch pointer-coarse:text-entry"
                    testId="composer-input"
                  />
                ) : (
                  <Textarea
                    ref={composer.inputRef}
                    id={id}
                    rows={1}
                    value={composer.text}
                    placeholder={placeholder}
                    readOnly={locked}
                    aria-describedby={remaining === null ? hintId : `${hintId} ${counterId}`}
                    aria-invalid={tooLong ? true : undefined}
                    {...composer.fieldProps}
                    className="max-h-60 min-h-10 flex-1 resize-none border-0 bg-transparent px-1 read-only:bg-transparent pointer-coarse:min-h-touch"
                    onChange={(event) => composer.change(event.target.value, event.target.selectionStart)}
                    onCopy={(event) =>
                      composer.copy(event.currentTarget.selectionStart, event.currentTarget.selectionEnd)
                    }
                    onCut={(event) =>
                      composer.copy(event.currentTarget.selectionStart, event.currentTarget.selectionEnd)
                    }
                    onKeyDown={composer.onKeyDown}
                    onPaste={(event) => {
                      if (composer.paste(event.clipboardData)) {
                        event.preventDefault();
                      }
                    }}
                    data-testid="composer-input"
                    data-field="text"
                  />
                )}
              </PopoverAnchor>
              {!richShown && <ModeToggle setting={mode} field={rich} size="iconLg" testId="composer-mode" />}
              <EmojiPicker
                label={texts.emoji}
                size="iconLg"
                // What is on its way no longer changes: the field is then disabled, and so is the picker.
                disabled={locked}
                onPick={(emoji) => composer.insertEmoji(emoji)}
                // The field holds an emoji of the Space by its name; sending turns it into its token.
                spaceEmoji={{
                  spaceId: space.id,
                  onPick: (emoji) => composer.insertEmoji(`:${emoji.name}:`, true),
                }}
                // The emoji is in the field: work continues there, not at the button.
                onClosed={(event) => {
                  event.preventDefault();
                  composer.focus();
                }}
                testId="composer-emoji"
              >
                <Smile aria-hidden="true" />
              </EmojiPicker>
              <div className="flex">
                <Button
                  type="submit"
                  size="iconLg"
                  aria-label={texts.send}
                  title={texts.send}
                  disabled={!composer.canSend}
                  join="start"
                  className={sendLook(composer.canSend)}
                  data-testid="composer-send"
                >
                  <Send aria-hidden="true" />
                </Button>
                <SendLaterMenu
                  disabled={!schedule.available}
                  onPick={(at) => {
                    dismissStart();
                    schedule.run(at);
                  }}
                  onCustom={() => {
                    schedule.dismiss();
                    setPicking(true);
                  }}
                  onPicked={focusInput}
                />
              </div>
            </div>
          </div>
        </SuggestionPopover>
        <p id={hintId} className="sr-only">
          {composer.enterSends ? texts.hint : texts.hintTouch}
        </p>
        {remaining !== null && <CharacterCounter id={counterId} remaining={remaining} testId="composer-counter" />}
      </form>
      <ScheduleDialog
        open={picking}
        onOpenChange={(open) => {
          setPicking(open);
          if (!open) {
            schedule.dismiss();
          }
        }}
        schedule={schedule}
        inThread={inThread}
        onScheduled={() => {
          scheduled.current = true;
        }}
        onCloseAutoFocus={(event) => {
          if (scheduled.current) {
            scheduled.current = false;
            event.preventDefault();
            focusInput();
          }
        }}
      />
      {offersWorkflows && (
        <StartFormDialog
          space={space}
          start={formStart}
          workflow={formFor}
          form={formFor?.form ?? null}
          open={formOpen}
          onOpenChange={setFormOpen}
          fallbackFocus={composer.fieldElement}
        />
      )}
    </>
  );
}
