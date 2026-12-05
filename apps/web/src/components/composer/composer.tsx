import { SendHorizontal, Smile } from "lucide-react";
import { useCallback, useId, useState } from "react";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { EmojiPicker } from "@/components/emoji/emoji-picker";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { CharacterCounter } from "./character-counter";
import { CommandReply } from "./command-reply";
import { SuggestionList } from "./suggestion-list";
import { TypingNotice } from "./typing-notice";
import { useComposer } from "./use-composer";

interface ComposerProps {
  space: Space;
  conversation: Conversation;
  // Der Thread, in den das Feld antwortet; ohne Angabe schreibt es in die Konversation.
  threadRootId?: string | null;
}

// Das Eingabefeld unter dem Verlauf oder unter einem Thread: ein Textfeld mit Markdown. `@`, `#`, `:` und ein `/` am Anfang öffnen Auswahllisten. Es bleibt auch ohne Verbindung bedienbar; was dann gesendet wird, steht im Verlauf als ausstehend oder fehlgeschlagen.
export function Composer({ space, conversation, threadRootId = null }: ComposerProps) {
  const messages = useMessages();
  const texts = messages.composer;
  const id = useId();
  const hintId = `${id}-hint`;
  const counterId = `${id}-counter`;
  const name = useConversationName(space)(conversation);
  const label = threadRootId === null ? texts.label(name) : messages.thread.composer;
  const composer = useComposer(space, conversation, threadRootId);
  const { remaining, suggestions, command } = composer;
  const tooLong = remaining !== null && remaining < 0;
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
      className="flex shrink-0 flex-col gap-1 border-t border-border px-6 pt-1 pb-3"
      onSubmit={(event) => {
        event.preventDefault();
        composer.submit();
      }}
      data-testid="composer"
      data-thread={threadRootId !== null}
      data-broadcast={composer.broadcast}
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
      <Popover
        open={suggestions !== null}
        onOpenChange={(open) => {
          if (!open) {
            suggestions?.dismiss();
          }
        }}
      >
        <div className="flex items-end gap-2">
          <label htmlFor={id} className="sr-only">
            {label}
          </label>
          <PopoverAnchor asChild>
            {/* Keine Längengrenze am Feld: Der Server zählt den Text ohne Leerraum am Rand, das Feld zählte ihn mit. */}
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
              data-testid="composer-input"
            />
          </PopoverAnchor>
          <EmojiPicker
            label={texts.emoji}
            size="iconLg"
            // Was unterwegs ist, ändert sich nicht mehr: Das Feld ist dann gesperrt, die Auswahl auch.
            disabled={command.running}
            onPick={composer.insertEmoji}
            // Das Emoji steht im Feld: Dort geht es weiter, nicht an der Schaltfläche.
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
            // Der Fokus bleibt im Textfeld, auch bei einem Klick in die Liste.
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
