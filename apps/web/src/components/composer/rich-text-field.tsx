import type { Ref } from "react";
import { createPortal } from "react-dom";
import { CustomEmojiImage } from "@/components/emoji/custom-emoji-image";
import { Formula } from "@/components/message/formula";
import { emojiText } from "@/lib/custom-emoji";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { RichField } from "./use-rich-field";
import type { ListProps } from "./use-suggestion-field";

interface RichTextFieldProps {
  // The box around the field: the suggestion list's anchor.
  ref?: Ref<HTMLDivElement>;
  field: RichField;
  labelledBy: string;
  describedBy: string | undefined;
  invalid: boolean;
  placeholder: string;
  locked: boolean;
  // What the field takes over from the suggestion lists, where it has them.
  listProps?: ListProps;
  // Size and padding of the text, the same for the placeholder.
  className: string;
  // The dialog it stands in puts the focus here first (`data-autofocus`).
  autoFocus?: boolean;
  testId: string;
}

// The editable element of the rich-text field (specification 3.7): a text box for assistive technology, with the
// label, the hint and the suggestion list of the text area it stands in for. The editor writes into it; the pictures of
// the emoji in the text and its formulas are drawn into the elements it holds for them.
export function RichTextField({
  ref,
  field,
  labelledBy,
  describedBy,
  invalid,
  placeholder,
  locked,
  listProps,
  className,
  autoFocus = false,
  testId,
}: RichTextFieldProps) {
  const texts = useMessages().composer.format;
  const selected = field.view.formats.formula;
  return (
    <div ref={ref} className="relative min-w-0 flex-1">
      {field.view.empty && (
        <div
          aria-hidden="true"
          className={cn("pointer-events-none absolute inset-x-0 top-0 truncate text-muted", className)}
        >
          {placeholder}
        </div>
      )}
      <div
        ref={field.rootRef}
        role="textbox"
        tabIndex={0}
        aria-multiline="true"
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        aria-invalid={invalid ? true : undefined}
        aria-readonly={locked ? true : undefined}
        aria-placeholder={placeholder}
        contentEditable={!locked}
        suppressContentEditableWarning
        spellCheck
        {...listProps}
        className={cn("overflow-y-auto wrap-break-word whitespace-pre-wrap text-foreground", className)}
        data-testid={testId}
        data-field="rich"
        data-autofocus={autoFocus ? "" : undefined}
      />
      {field.emoji.map(({ key, name, emoji, element }) =>
        createPortal(emoji === null ? emojiText(name) : <CustomEmojiImage emoji={emoji} />, element, key),
      )}
      {field.formulas.map(({ key, element, ...formula }) =>
        createPortal(
          <span
            className={cn(
              "max-w-full cursor-pointer rounded-control",
              formula.display ? "block w-fit" : "inline-block",
              selected?.key === key && "bg-accent-subtle outline-2 outline-focus",
            )}
          >
            <Formula {...formula} inField />
          </span>,
          element,
          key,
        ),
      )}
      {/* A selected formula is no text the caret stands in: a screen reader would say nothing. */}
      <div aria-live="polite" className="sr-only">
        {selected !== null && texts.formulaSelected({ source: selected.source })}
      </div>
    </div>
  );
}
