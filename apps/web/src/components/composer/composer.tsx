import { SendHorizontal } from "lucide-react";
import { useId } from "react";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { CharacterCounter } from "./character-counter";
import { useComposer } from "./use-composer";

interface ComposerProps {
  space: Space;
  conversation: Conversation;
}

// Das Eingabefeld unter dem Verlauf: ein Textfeld mit Markdown. Es bleibt auch ohne Verbindung bedienbar; was dann gesendet wird, steht im Verlauf als ausstehend oder fehlgeschlagen.
export function Composer({ space, conversation }: ComposerProps) {
  const texts = useMessages().composer;
  const id = useId();
  const hintId = `${id}-hint`;
  const counterId = `${id}-counter`;
  const label = texts.label(useConversationName(space)(conversation));
  const composer = useComposer(space.id, conversation.id);
  const { remaining } = composer;
  const tooLong = remaining !== null && remaining < 0;
  return (
    <form
      className="flex shrink-0 flex-col gap-1 border-t border-border px-6 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        composer.submit();
      }}
      data-testid="composer"
    >
      <div className="flex items-end gap-2">
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
        {/* Keine Längengrenze am Feld: Der Server zählt den Text ohne Leerraum am Rand, das Feld zählte ihn mit. */}
        <Textarea
          ref={composer.inputRef}
          id={id}
          rows={1}
          value={composer.text}
          placeholder={label}
          aria-describedby={remaining === null ? hintId : `${hintId} ${counterId}`}
          aria-invalid={tooLong ? true : undefined}
          className="max-h-60 min-h-10 flex-1 resize-none"
          onChange={(event) => composer.change(event.target.value)}
          onKeyDown={composer.onKeyDown}
          data-testid="composer-input"
        />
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
      <p id={hintId} className="sr-only">
        {texts.hint}
      </p>
      {remaining !== null && <CharacterCounter id={counterId} remaining={remaining} testId="composer-counter" />}
    </form>
  );
}
