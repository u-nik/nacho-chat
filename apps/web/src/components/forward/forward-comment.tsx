import { useEffect, useId, useRef } from "react";
import { CharacterCounter } from "@/components/composer/character-counter";
import { FormatToolbar } from "@/components/composer/format-toolbar";
import { ModeToggle } from "@/components/composer/mode-toggle";
import { RichTextField } from "@/components/composer/rich-text-field";
import { SuggestionPopover } from "@/components/composer/suggestion-popover";
import { useAutosize } from "@/components/composer/use-autosize";
import { useComposerMode } from "@/components/composer/use-composer-mode";
import { useEnterSends } from "@/components/composer/use-enter-sends";
import { useRichField } from "@/components/composer/use-rich-field";
import { useSuggestionField } from "@/components/composer/use-suggestion-field";
import { Label } from "@/components/ui/label";
import { PopoverAnchor } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { isComposing, isSubmitKey } from "@/lib/composer";
import { insertAt } from "@/lib/mentions";
import type { FieldKey } from "@/lib/rich-text/view";
import { hasFormulas } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import type { ForwardFormState } from "./use-forward-form";

interface ForwardCommentProps {
  space: Space;
  // Where the message goes: the comment mentions people there.
  target: Conversation;
  form: ForwardFormState;
  describedBy: string | undefined;
}

// The comment on a forwarded message, in the composer's field: Enter sends (on a touch screen without a keyboard, the
// button does), `@`, `#` and `:` open the suggestion lists. A comment is never a command.
export function ForwardComment({ space, target, form, describedBy }: ForwardCommentProps) {
  const texts = useMessages().forward;
  const enterSends = useEnterSends();
  const id = useId();
  const labelId = `${id}-label`;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const { text, mentions } = form.comment;
  const invalid = form.remaining !== null && form.remaining < 0;
  useAutosize(inputRef);
  const mode = useComposerMode();
  const rich = useRichField({
    wanted: mode.mode === "rich",
    text,
    ranges: mentions.ranges,
    known: mentions.known,
    emoji: form.emoji,
    broadcast: form.broadcast,
    formulas: hasFormulas(space),
    locked: form.busy,
    inputRef,
    change: (next, ranges) => form.setComment(next, null, ranges),
    key: (event) => onKey(event),
  });
  const controller = rich.controller;
  const field = useSuggestionField({
    space,
    conversation: target,
    inputRef,
    text,
    ranges: mentions.ranges,
    commands: false,
    caretText: controller === null ? undefined : rich.view.caret,
    insert: (range, inserted, pick) => {
      if (form.busy) {
        return null;
      }
      if (controller !== null) {
        controller.insert(range, inserted, pick);
        return null;
      }
      form.insert(range, inserted, pick);
      return insertAt(text, range, inserted).caret;
    },
  });
  // The dialog's focus goes on in the comment once a target is chosen; the editor, which replaces the text area as soon
  // as it is loaded, takes it over.
  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => {
    const active = document.activeElement;
    if (
      controller !== null &&
      (active === null || active === document.body || active.getAttribute("role") === "dialog")
    ) {
      controller.focus(true);
    }
  }, [controller]);
  const onKey = (event: FieldKey) => {
    if (isComposing(event.nativeEvent) || field.listKey(event)) {
      return;
    }
    // Escape stays with the dialog.
    if (isSubmitKey(event.nativeEvent, enterSends)) {
      event.preventDefault();
      form.send();
    }
  };
  const richShown = controller !== null;
  const toggle = <ModeToggle setting={mode} field={rich} size="icon" testId="forward-comment-mode" />;
  return (
    <div className="flex flex-col gap-2">
      <Label id={labelId} htmlFor={id}>
        {texts.comment}
      </Label>
      <div
        className="focus-box flex flex-col gap-2 rounded-control border border-control bg-surface px-3 py-2 has-aria-invalid:border-danger data-[locked=true]:bg-surface-raised"
        data-locked={form.busy}
      >
        {richShown && <FormatToolbar field={rich} locked={form.busy} end={toggle} testId="forward-comment-toolbar" />}
        <div className="flex items-start gap-2">
          <SuggestionPopover
            suggestions={field.suggestions}
            fieldElement={() => (controller !== null ? rich.root.current : inputRef.current)}
            onIds={field.onIds}
            side="bottom"
          >
            <PopoverAnchor asChild>
              {richShown ? (
                <RichTextField
                  field={rich}
                  labelledBy={labelId}
                  describedBy={describedBy}
                  invalid={invalid}
                  placeholder=""
                  locked={form.busy}
                  listProps={field.listProps}
                  className="max-h-40 min-h-12 text-body pointer-coarse:text-entry"
                  testId="forward-comment"
                />
              ) : (
                <Textarea
                  ref={inputRef}
                  id={id}
                  rows={2}
                  value={text}
                  readOnly={form.busy}
                  aria-describedby={describedBy}
                  aria-invalid={invalid ? true : undefined}
                  {...field.fieldProps}
                  className="max-h-40 min-h-12 flex-1 resize-none border-0 bg-transparent p-0 read-only:bg-transparent"
                  onChange={(event) => {
                    field.changed(event.target.selectionStart);
                    form.setComment(event.target.value, event.target.selectionStart);
                  }}
                  onCopy={(event) => form.copy(event.currentTarget.selectionStart, event.currentTarget.selectionEnd)}
                  onCut={(event) => form.copy(event.currentTarget.selectionStart, event.currentTarget.selectionEnd)}
                  onKeyDown={onKey}
                  data-testid="forward-comment"
                  data-field="text"
                />
              )}
            </PopoverAnchor>
          </SuggestionPopover>
          {!richShown && toggle}
        </div>
      </div>
      {form.remaining !== null && <CharacterCounter remaining={form.remaining} testId="forward-comment-counter" />}
    </div>
  );
}
