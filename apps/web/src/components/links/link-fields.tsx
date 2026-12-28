import { SmilePlus, X } from "lucide-react";
import { useRef } from "react";
import { EmojiPicker } from "@/components/emoji/emoji-picker";
import { FormField } from "@/components/form/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { LIMITS, LINK_TITLE_INPUT_MAX_LENGTH } from "@/constants/limits";
import type { FieldErrorCode } from "@/lib/api/errors";
import type { LinkDraft } from "@/lib/conversation-links";
import { useMessages } from "@/messages";

export interface LinkFieldErrors {
  title: FieldErrorCode | null;
  url: FieldErrorCode | null;
}

interface LinkFieldsProps {
  draft: LinkDraft;
  setField: <K extends keyof LinkDraft>(field: K, value: LinkDraft[K]) => void;
  errors: LinkFieldErrors;
  disabled: boolean;
}

// Title, address and emoji of a link, in "Add link" and "Edit link". The emoji stands on the button that chooses it.
export function LinkFields({ draft, setField, errors, disabled }: LinkFieldsProps) {
  const messages = useMessages();
  const texts = messages.conversationLinks;
  const title = useRef<HTMLInputElement>(null);
  // Whether the picker closed with an emoji: then focus goes on in the title, otherwise back to its button.
  const picked = useRef(false);
  return (
    <>
      <FormField
        label={texts.title}
        error={
          errors.title === null
            ? null
            : errors.title === "too_long"
              ? texts.tooLong({ max: LIMITS.linkTitleLength })
              : messages.fieldErrors[errors.title]
        }
        errorCode={errors.title}
        testId="link-title-input"
      >
        {(control) => (
          <div className="flex items-center gap-2">
            <EmojiPicker
              label={draft.emoji === "" ? texts.chooseEmoji : texts.changeEmoji({ emoji: draft.emoji })}
              variant="outline"
              size="iconLg"
              disabled={disabled}
              className="shrink-0"
              onPick={(emoji) => {
                picked.current = true;
                setField("emoji", emoji);
              }}
              onClosed={(event) => {
                if (picked.current) {
                  picked.current = false;
                  event.preventDefault();
                  title.current?.focus();
                }
              }}
              testId="link-emoji"
            >
              {draft.emoji === "" ? <SmilePlus aria-hidden="true" /> : <span aria-hidden="true">{draft.emoji}</span>}
            </EmojiPicker>
            {draft.emoji !== "" && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={texts.removeEmoji}
                title={texts.removeEmoji}
                className="shrink-0 text-muted hover:text-foreground"
                onClick={() => {
                  setField("emoji", "");
                  // The button goes with the emoji.
                  title.current?.focus();
                }}
                data-testid="link-emoji-remove"
              >
                <X aria-hidden="true" />
              </Button>
            )}
            <Input
              {...control}
              ref={title}
              value={draft.title}
              onChange={(event) => setField("title", event.target.value)}
              placeholder={texts.titlePlaceholder}
              maxLength={LINK_TITLE_INPUT_MAX_LENGTH}
              autoComplete="off"
              data-autofocus
              data-testid="link-title-input"
            />
          </div>
        )}
      </FormField>
      <FormField
        label={texts.url}
        error={
          errors.url === null
            ? null
            : errors.url === "too_long"
              ? texts.tooLong({ max: LIMITS.linkUrlLength })
              : errors.url === "required"
                ? messages.fieldErrors.required
                : texts.urlInvalid
        }
        errorCode={errors.url}
        testId="link-url-input"
      >
        {(control) => (
          // No length limit on the field: a pasted address would be cut off without a word.
          <Input
            {...control}
            inputMode="url"
            value={draft.url}
            onChange={(event) => setField("url", event.target.value)}
            placeholder={texts.urlPlaceholder}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            data-testid="link-url-input"
          />
        )}
      </FormField>
    </>
  );
}
