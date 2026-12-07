import { SendHorizontal, Smile } from "lucide-react";
import { type DragEvent, useCallback, useId, useState } from "react";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { EmojiPicker } from "@/components/emoji/emoji-picker";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { pasteCarriesFiles } from "@/lib/files";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { AttachButton } from "./attach-button";
import { CharacterCounter } from "./character-counter";
import { CommandReply } from "./command-reply";
import { PendingAttachments } from "./pending-attachments";
import { RefusedFiles } from "./refused-files";
import { SuggestionList } from "./suggestion-list";
import { TypingNotice } from "./typing-notice";
import { useComposer } from "./use-composer";

interface ComposerProps {
  space: Space;
  conversation: Conversation;
  // The thread that the composer replies in; without it, the composer writes into the conversation.
  threadRootId?: string | null;
}

function carriesFiles(event: DragEvent): boolean {
  return event.dataTransfer.types.includes("Files");
}

// The composer below the history or below a thread: a text field with Markdown. `@`, `#`, `:` and a `/` at the start
// open suggestion lists. Files are added through the paper clip, by dropping them on the field or by pasting. It stays
// usable without a connection; whatever is sent then appears in the history as pending or failed.
export function Composer({ space, conversation, threadRootId = null }: ComposerProps) {
  const messages = useMessages();
  const texts = messages.composer;
  const id = useId();
  const hintId = `${id}-hint`;
  const counterId = `${id}-counter`;
  const name = useConversationName(space)(conversation);
  const label = threadRootId === null ? texts.label(name) : messages.thread.composer;
  const composer = useComposer(space, conversation, threadRootId);
  const { remaining, suggestions, command, attachments } = composer;
  const tooLong = remaining !== null && remaining < 0;
  // A file is hovering over the field.
  const [dragging, setDragging] = useState(false);
  const [listIds, setListIds] = useState<{ list: string | null; active: string | null }>({ list: null, active: null });
  const onIds = useCallback(
    (list: string | null, active: string | null) =>
      setListIds((ids) => (ids.list === list && ids.active === active ? ids : { list, active })),
    [],
  );
  const caretOf = (input: HTMLTextAreaElement) =>
    input.selectionStart === input.selectionEnd ? input.selectionStart : null;
  return (
    <form
      className="flex shrink-0 flex-col gap-1 border-t border-border px-6 pt-1 pb-3 data-[dragging=true]:bg-surface-raised"
      onSubmit={(event) => {
        event.preventDefault();
        composer.submit();
      }}
      onDragOver={(event) => {
        if (carriesFiles(event)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = command.running ? "none" : "copy";
          setDragging(!command.running);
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
          if (!command.running) {
            attachments.add([...event.dataTransfer.files]);
          }
        }
      }}
      data-testid="composer"
      data-thread={threadRootId !== null}
      data-broadcast={composer.broadcast}
      data-dragging={dragging}
    >
      <TypingNotice
        place={{ spaceId: space.id, conversationId: conversation.id, threadRootId }}
        ownMemberId={space.membership.memberId}
      />
      {command.reply !== null && <CommandReply space={space} reply={command.reply} onDismiss={command.dismissReply} />}
      {command.error != null && (
        <ErrorNote
          error={command.error}
          overrides={{ invalid_request: texts.command.failed }}
          testId="composer-command-error"
        />
      )}
      {dragging && (
        <p className="text-caption text-muted" data-testid="composer-drop-hint">
          {messages.files.dropHere}
        </p>
      )}
      <RefusedFiles refused={attachments.refused} onDismiss={attachments.dismissRefused} />
      <PendingAttachments
        items={attachments.items}
        locked={command.running}
        onRetry={attachments.retry}
        onRemove={attachments.remove}
      />
      <Popover
        open={suggestions !== null}
        onOpenChange={(open) => {
          if (!open) {
            suggestions?.dismiss();
          }
        }}
      >
        <div className="flex items-end gap-2">
          <AttachButton disabled={command.running} onFiles={attachments.add} />
          <label htmlFor={id} className="sr-only">
            {label}
          </label>
          <PopoverAnchor asChild>
            {/* No length limit on the field: the server counts the text without whitespace at the edges, the field
                would count it. */}
            <Textarea
              ref={composer.inputRef}
              id={id}
              rows={1}
              value={composer.text}
              placeholder={label}
              readOnly={command.running}
              aria-describedby={remaining === null ? hintId : `${hintId} ${counterId}`}
              aria-invalid={tooLong ? true : undefined}
              aria-autocomplete="list"
              aria-controls={suggestions === null ? undefined : (listIds.list ?? undefined)}
              aria-activedescendant={suggestions === null ? undefined : (listIds.active ?? undefined)}
              className="max-h-60 min-h-10 flex-1 resize-none"
              onChange={(event) => composer.change(event.target.value, event.target.selectionStart)}
              onSelect={(event) => composer.moveCaret(caretOf(event.currentTarget))}
              onFocus={() => composer.setFocused(true)}
              onBlur={() => composer.setFocused(false)}
              onKeyDown={composer.onKeyDown}
              onPaste={(event) => {
                const clipboard = event.clipboardData;
                const files = [...clipboard.files];
                if (
                  !command.running &&
                  pasteCarriesFiles(
                    files.length,
                    clipboard.getData("text/plain"),
                    clipboard.types.includes("text/html"),
                  )
                ) {
                  event.preventDefault();
                  attachments.add(files);
                }
              }}
              data-testid="composer-input"
            />
          </PopoverAnchor>
          <EmojiPicker
            label={texts.emoji}
            size="iconLg"
            // What is on its way no longer changes: the field is then disabled, and so is the picker.
            disabled={command.running}
            onPick={composer.insertEmoji}
            // The emoji is in the field: work continues there, not at the button.
            onClosed={(event) => {
              event.preventDefault();
              composer.inputRef.current?.focus();
            }}
            testId="composer-emoji"
          >
            <Smile aria-hidden="true" />
          </EmojiPicker>
          <Button
            type="submit"
            size="iconLg"
            aria-label={texts.send}
            title={texts.send}
            disabled={!composer.canSend}
            data-testid="composer-send"
          >
            <SendHorizontal aria-hidden="true" />
          </Button>
        </div>
        {suggestions !== null && (
          <PopoverContent
            side="top"
            align="start"
            className="w-80 p-0"
            keepsHotkeys={false}
            // Focus stays in the text field, even on a click into the list.
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onMouseDown={(event) => event.preventDefault()}
            onInteractOutside={(event) => {
              if (event.target instanceof Node && composer.inputRef.current?.contains(event.target)) {
                event.preventDefault();
              }
            }}
          >
            <SuggestionList
              kind={suggestions.kind}
              items={suggestions.items}
              activeKey={suggestions.activeKey}
              onActiveKey={suggestions.setActiveKey}
              onIds={onIds}
              onPick={suggestions.pick}
            />
          </PopoverContent>
        )}
      </Popover>
      <p id={hintId} className="sr-only">
        {texts.hint}
      </p>
      {remaining !== null && <CharacterCounter id={counterId} remaining={remaining} testId="composer-counter" />}
    </form>
  );
}
