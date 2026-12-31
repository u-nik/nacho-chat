import { RemoveFormatting, Smile, Type } from "lucide-react";
import { type DragEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { FilesElsewhere } from "@/components/drafts/files-elsewhere";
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
import type { EditLast } from "@/lib/composer";
import { canAskToAcknowledge, isChannel, isOwnChat } from "@/lib/conversations";
import { isMarked, NO_MARKS } from "@/lib/priority";
import { cn } from "@/lib/utils";
import { channelWorkflowRights } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { ChannelWorkflow, Conversation, Space } from "@/types";
import { AlsoInConversation } from "./also-in-conversation";
import { AttachButton } from "./attach-button";
import { CharacterCounter } from "./character-counter";
import { ChosenMarks } from "./chosen-marks";
import { ClipPanel } from "./clip-panel";
import { CommandReply } from "./command-reply";
import { FormatToolbar } from "./format-toolbar";
import { ModeToggle } from "./mode-toggle";
import { PendingAttachments } from "./pending-attachments";
import { PriorityMenu } from "./priority-menu";
import { RecordButtons } from "./record-buttons";
import { RefusedFiles } from "./refused-files";
import { RichTextField } from "./rich-text-field";
import { ScheduleDialog } from "./schedule-dialog";
import { ScheduledNotice } from "./scheduled-notice";
import { SelfDeletingMenu } from "./self-deleting-menu";
import { SelfDeletingNotice } from "./self-deleting-notice";
import { SendButton } from "./send-button";
import { SuggestionPopover } from "./suggestion-popover";
import { TypingNotice } from "./typing-notice";
import { useComposer } from "./use-composer";
import { useComposerActive } from "./use-composer-active";
import { useScheduleErrorTexts } from "./use-schedule-error-texts";

interface ComposerProps {
  space: Space;
  conversation: Conversation;
  // The thread that the composer replies in; without it, the composer writes into the conversation.
  threadRootId?: string | null;
  // Arrow up in the empty field opens the person's last message where the composer writes to (3.7).
  onEditLast: EditLast;
}

function carriesFiles(event: DragEvent): boolean {
  return event.dataTransfer.types.includes("Files");
}

// The composer below the history or below a thread: a rich-text field with its toolbar, or, as the account chooses, a
// text field with Markdown (specification 3.7). It is one line high until the person writes in it. `@`, `#`, `:` and a
// `/` at the start open suggestion lists. Files are added through the paper clip, by dropping them on the field or by
// pasting; next to the paper clip, a clip is recorded. It stays usable without a connection; whatever is sent then
// appears in the history as pending or failed. Holding the send button schedules the message instead; the lightning
// starts a workflow.
export function Composer({ space, conversation, threadRootId = null, onEditLast }: ComposerProps) {
  const messages = useMessages();
  const texts = messages.composer;
  const id = useId();
  const labelId = `${id}-label`;
  const hintId = `${id}-hint`;
  const counterId = `${id}-counter`;
  const clipHintId = `${id}-clip-hint`;
  const selfDeletingId = `${id}-self-deleting`;
  const name = useConversationName(space)(conversation);
  const ownChat = isOwnChat(conversation);
  const label =
    threadRootId !== null
      ? messages.thread.composer
      : isChannel(conversation)
        ? texts.channelLabel({ name })
        : ownChat
          ? messages.conversation.own.composer
          : texts.label({ name });
  // Whoever goes on writing has seen what the last start of a workflow failed on.
  const composer = useComposer(space, conversation, threadRootId, onEditLast, () => dismissStart());
  const workflow = useStartWorkflow(space, conversation.id);
  const formStart = useStartWorkflow(space, conversation.id);
  // Workflows start in a channel the person belongs to, not in a thread or a direct message, and not for a guest (3.25).
  const offersWorkflows = threadRootId === null && channelWorkflowRights(space, conversation).see;
  const startable = useStartableWorkflows(space, conversation.id, offersWorkflows);
  // A workflow that begins with a form starts from its dialog.
  const [formFor, setFormFor] = useState<ChannelWorkflow | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const dismissStart = () => {
    if (workflow.error != null) {
      workflow.dismiss();
    }
  };
  const { remaining, suggestions, command, attachments, clip, schedule, locked, rich, mode, selfDeleting } = composer;
  // A message that deletes itself takes text only.
  const noFiles = selfDeleting.seconds === null ? null : messages.selfDeleting.noFiles;
  const richShown = rich.controller !== null;
  const tooLong = remaining !== null && remaining < 0;
  const inThread = threadRootId !== null;
  // What a screen reader says about the field: how to send, that the message deletes itself, why nothing goes out now,
  // how much room is left.
  const describedBy = [
    hintId,
    selfDeleting.seconds === null ? null : selfDeletingId,
    composer.heldBackByClip ? clipHintId : null,
    remaining === null ? null : counterId,
  ]
    .filter((part) => part !== null)
    .join(" ");
  const scheduleErrorTexts = useScheduleErrorTexts(schedule.error, inThread);
  // "Custom time …" is open; its errors show in the dialog, not below the field.
  const [picking, setPicking] = useState(false);
  // The dialog closes after scheduling: for whoever was writing, work continues in the emptied field.
  const scheduled = useRef(false);
  const goesOn = useRef(false);
  const focusInput = composer.focus;
  // A file is hovering over the field.
  const [dragging, setDragging] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const { active, onFocus, onBlur } = useComposerActive(composer.fieldElement, picking || formOpen);
  const { setWriting } = composer;
  useEffect(() => setWriting(active), [setWriting, active]);
  // Focus is in the row "Also send to": it does not go away under whoever unticks it with the keyboard.
  const alsoRow = useRef<HTMLDivElement>(null);
  const [alsoFocused, setAlsoFocused] = useState(false);
  // In a narrow window the suggestion list rises from the composer as a sheet over the history, the width of the
  // column; next to it, it is a popover at the caret's line. While the person writes there, the field has the whole
  // width and the buttons a row of their own below it; at rest only the paper clip and Send stay next to it.
  const narrow = !useWideLayout();
  const stacked = narrow && active;
  const buttons = !narrow || active;
  // Above the buttons, the text starts where their icons do.
  const inset = stacked ? "px-3" : "px-1";
  // In a narrow window the toolbar would take two rows: a button shows it.
  const [formatting, setFormatting] = useState(false);
  // There the placeholder is short, so that it fits on one line; the label keeps the name. That of the person's own chat
  // is short anyway.
  const placeholder = narrow && threadRootId === null && !ownChat ? texts.placeholderNarrow : label;
  // At rest, a longer draft shows its first line.
  useLayoutEffect(() => {
    if (!active) {
      composer.fieldElement()?.scrollTo({ top: 0 });
    }
  });
  return (
    <>
      <form
        ref={form}
        className="relative flex shrink-0 flex-col gap-1 px-4 pt-1 pb-4 data-[dragging=true]:bg-surface-raised md:px-6 md:pb-6"
        onSubmit={(event) => {
          event.preventDefault();
          dismissStart();
          composer.submit();
        }}
        onFocus={(event) => {
          setAlsoFocused(alsoRow.current?.contains(event.target) === true);
          onFocus(event);
        }}
        onBlur={(event) => {
          // Not when the window loses focus: the element gets it back with the window.
          if (document.activeElement !== event.target) {
            setAlsoFocused(false);
          }
          onBlur(event);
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
        data-active={active}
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
        <ClipPanel clip={clip} locked={locked} onLeft={focusInput} />
        <FilesElsewhere count={composer.filesElsewhere} />
        <SuggestionPopover
          suggestions={suggestions}
          fieldElement={composer.fieldElement}
          onIds={composer.onIds}
          side="top"
          sheet={narrow}
        >
          {/* One floating box: focus in the field rings it; a too-long text marks it (the field has no border). */}
          <div
            className="focus-box flex flex-col gap-1 rounded-surface border border-control bg-surface p-1 shadow-raised has-aria-invalid:border-danger data-[locked=true]:bg-surface-raised"
            data-testid="composer-box"
            data-locked={locked}
            data-field={richShown ? "rich" : "text"}
          >
            {/* At rest it stays while it is ticked: a draft sent from there does not go to the channel unnoticed. */}
            {composer.also.offered && (active || composer.also.checked || alsoFocused) && (
              <AlsoInConversation
                ref={alsoRow}
                channel={isChannel(conversation) ? name : null}
                checked={composer.also.checked}
                disabled={composer.also.disabled}
                onChange={composer.also.change}
              />
            )}
            {selfDeleting.seconds !== null && (
              <SelfDeletingNotice
                id={selfDeletingId}
                seconds={selfDeleting.seconds}
                disabled={locked}
                onTurnOff={() => {
                  selfDeleting.change(null);
                  focusInput();
                }}
              />
            )}
            {/* Also at rest: what the next message is marked with never goes out unnoticed. */}
            {isMarked(composer.marks.chosen) && (
              <ChosenMarks
                marks={composer.marks.chosen}
                disabled={composer.marks.disabled}
                onClear={() => {
                  composer.marks.change(NO_MARKS);
                  // The button is gone, and focus with it.
                  focusInput();
                }}
              />
            )}
            {richShown && (
              <FormatToolbar
                field={rich}
                locked={locked}
                shown={active && (!narrow || formatting)}
                onNeeded={() => setFormatting(true)}
                end={
                  <ModeToggle
                    setting={mode}
                    field={rich}
                    size="icon"
                    // The button that shows this toolbar carries the usual one.
                    icon={narrow ? RemoveFormatting : Type}
                    testId="composer-mode"
                  />
                }
                testId="composer-toolbar"
              />
            )}
            <div className={cn("flex items-end gap-1", stacked && "flex-wrap gap-x-0")}>
              <AttachButton disabled={locked} reason={noFiles} onFiles={attachments.add} />
              {buttons && (
                <RecordButtons disabled={locked} obstacle={clip.obstacle} reason={noFiles} onStart={clip.start} />
              )}
              {offersWorkflows && buttons && (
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
              {/* In the narrow layout the flag stands at the end of the text: the row of buttons below is full. */}
              <div className={cn("flex min-w-0 flex-1 items-end gap-1", stacked && "order-first basis-full gap-x-0")}>
                {composer.marks.offered && buttons && (
                  <PriorityMenu
                    marks={composer.marks.chosen}
                    asks={canAskToAcknowledge(conversation, space.membership.memberId)}
                    selfDeleting={selfDeleting.seconds !== null}
                    className={cn(stacked && "order-last")}
                    disabled={composer.marks.disabled}
                    onChange={composer.marks.change}
                    onChosen={focusInput}
                  />
                )}
                <PopoverAnchor asChild>
                  <div className="flex min-w-0 flex-1">
                    {/* No length limit on the field: the server counts the text without whitespace at the edges, the
                    field would count it. */}
                    {richShown ? (
                      <RichTextField
                        field={rich}
                        labelledBy={labelId}
                        describedBy={describedBy}
                        invalid={tooLong}
                        placeholder={placeholder}
                        locked={locked}
                        listProps={composer.listProps}
                        className={cn(
                          "min-h-10 py-2 text-body pointer-coarse:min-h-touch pointer-coarse:text-entry",
                          inset,
                          active ? "max-h-60" : "first-line",
                        )}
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
                        aria-describedby={describedBy}
                        aria-invalid={tooLong ? true : undefined}
                        {...composer.fieldProps}
                        className={cn(
                          "min-h-10 flex-1 resize-none border-0 bg-transparent read-only:bg-transparent pointer-coarse:min-h-touch",
                          inset,
                          active ? "max-h-60" : "first-line",
                        )}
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
                  </div>
                </PopoverAnchor>
                {/* Beside the field in every layout: the row of buttons below it has no room for another one. */}
                {selfDeleting.offered && buttons && (
                  <SelfDeletingMenu
                    seconds={selfDeleting.seconds}
                    obstacle={selfDeleting.obstacle}
                    disabled={locked}
                    onChange={selfDeleting.change}
                    // Work continues in the field, whatever was chosen.
                    onClosed={focusInput}
                  />
                )}
              </div>
              {buttons && !richShown && <ModeToggle setting={mode} field={rich} size="iconLg" testId="composer-mode" />}
              {stacked && richShown && (
                <Button
                  variant="ghost"
                  size="iconLg"
                  aria-label={texts.format.toolbar}
                  aria-expanded={formatting}
                  title={texts.format.toolbar}
                  className="border border-transparent aria-expanded:border-control aria-expanded:bg-surface-raised"
                  // A tap keeps focus in the field, and with it the on-screen keyboard.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setFormatting((shown) => !shown)}
                  data-testid="composer-formatting"
                >
                  <Type aria-hidden="true" />
                </Button>
              )}
              {buttons && (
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
              )}
              <div className="ms-auto">
                <SendButton
                  ready={composer.canSend}
                  blockedBy={composer.heldBackByClip ? clipHintId : null}
                  schedulable={schedule.available}
                  form={form}
                  onPick={(at) => {
                    dismissStart();
                    schedule.run(at);
                  }}
                  onCustom={(writesOn) => {
                    goesOn.current = writesOn;
                    schedule.dismiss();
                    setPicking(true);
                  }}
                  writing={active}
                  focusField={focusInput}
                />
              </div>
            </div>
          </div>
        </SuggestionPopover>
        <p id={hintId} className="sr-only">
          {composer.enterSends ? texts.hint : texts.hintTouch}
        </p>
        {/* For whoever overlooks the clip above the field: Enter and Send do nothing until it is decided on. */}
        {composer.heldBackByClip && (
          <p id={clipHintId} className="text-caption text-muted" data-testid="composer-clip-hint">
            {messages.clip.holdsBack}
          </p>
        )}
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
            if (goesOn.current) {
              focusInput();
            }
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
