import { useEffect, useRef } from "react";
import { CharacterCounter } from "@/components/composer/character-counter";
import { FormatToolbar } from "@/components/composer/format-toolbar";
import { ModeToggle } from "@/components/composer/mode-toggle";
import { RichTextField } from "@/components/composer/rich-text-field";
import { useComposerMode } from "@/components/composer/use-composer-mode";
import { useRichField } from "@/components/composer/use-rich-field";
import { ConflictNotice } from "@/components/form/conflict-notice";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { hasFormulas } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { ScheduledMessage, Space } from "@/types";
import { useScheduledEditForm } from "./use-scheduled-edit-form";
import { useScheduledRecord } from "./use-scheduled-record";

interface ScheduledEditFormProps {
  space: Space;
  // The message as the list has it now; null once it has gone out or was deleted.
  current: ScheduledMessage | null;
  // The message as it was when the dialog opened.
  opened: ScheduledMessage;
  broadcast: boolean;
}

// The content of "Edit text": the scheduled message's text with names instead of IDs, saved as the server stores it.
// The field is the composer's: rich text or the text field with Markdown, as the account chooses (specification 3.7).
export function ScheduledEditForm({ space, current, opened, broadcast }: ScheduledEditFormProps) {
  const messages = useMessages();
  const texts = messages.scheduled.editDialog;
  const { record, gone } = useScheduledRecord(current, opened);
  const { form, mentions, emoji, setText, submit, busy, conflict, remaining, textError, error } = useScheduledEditForm(
    space,
    record,
    gone,
    broadcast,
  );
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const locked = busy || gone;
  const mode = useComposerMode();
  const rich = useRichField({
    wanted: mode.mode === "rich",
    text: form.draft.text,
    ranges: mentions.ranges,
    known: mentions.known,
    emoji,
    broadcast,
    formulas: hasFormulas(space),
    locked,
    inputRef,
    change: (next, ranges) => setText(next, null, ranges),
    // Enter starts a new line and Escape closes the dialog, as in the text area.
    key: () => {},
  });
  const richShown = rich.controller !== null;
  // The text has the focus when the dialog opens (`data-autofocus`). The editor, which replaces the text area right after
  // it, takes it over, unless something else in the dialog has it by then.
  useEffect(() => {
    const active = document.activeElement;
    if (
      rich.controller !== null &&
      (active === null || active === document.body || active.getAttribute("role") === "dialog")
    ) {
      rich.controller.focus(true);
    }
  }, [rich.controller]);
  const toggle = <ModeToggle setting={mode} field={rich} size="icon" testId="scheduled-edit-mode" />;
  return (
    <form
      onSubmit={submit}
      noValidate
      className="flex flex-col gap-6"
      data-testid="scheduled-edit-form"
      data-unsaved={form.dirty ? "" : undefined}
      data-etag={form.etag}
    >
      {gone && (
        <Notice tone="warning" role="status" testId="scheduled-edit-gone">
          {texts.gone}
        </Notice>
      )}
      <fieldset disabled={busy} className="flex flex-col gap-2">
        <FormField
          label={texts.label}
          error={textError === null ? null : messages.fieldErrors[textError]}
          errorCode={textError}
          testId="scheduled-edit-input"
        >
          {(control, labelId) =>
            // No length limit on the field: the server counts the text without whitespace at the edges.
            richShown ? (
              <div
                className="focus-box flex flex-col gap-2 rounded-control border border-control bg-surface px-3 py-2 has-aria-invalid:border-danger data-[locked=true]:bg-surface-raised"
                data-locked={locked}
              >
                <FormatToolbar field={rich} locked={locked} end={toggle} testId="scheduled-edit-toolbar" />
                <RichTextField
                  field={rich}
                  labelledBy={labelId}
                  describedBy={control["aria-describedby"]}
                  invalid={control["aria-invalid"] === true}
                  placeholder=""
                  locked={locked}
                  className="max-h-80 min-h-24 text-body pointer-coarse:text-entry"
                  autoFocus
                  testId="scheduled-edit-input"
                />
              </div>
            ) : (
              <div className="flex flex-col items-end gap-1">
                {toggle}
                <Textarea
                  {...control}
                  ref={inputRef}
                  rows={6}
                  value={form.draft.text}
                  readOnly={gone}
                  className="max-h-80 resize-y"
                  onChange={(event) => setText(event.target.value, event.target.selectionStart)}
                  data-testid="scheduled-edit-input"
                  data-field="text"
                  data-autofocus
                />
              </div>
            )
          }
        </FormField>
        {remaining !== null && <CharacterCounter remaining={remaining} testId="scheduled-edit-counter" />}
      </fieldset>
      {error != null && <ErrorNote error={error} testId="scheduled-edit-error" />}
      <DialogFooter note={conflict && <ConflictNotice onDiscard={form.discard} onKeep={form.rebase} />}>
        <DialogClose asChild>
          <Button variant="secondary" disabled={busy} data-testid="scheduled-edit-cancel">
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={busy}
          label={messages.common.save}
          busyLabel={messages.common.saving}
          disabled={gone || conflict}
          data-testid="scheduled-edit-save"
        />
      </DialogFooter>
    </form>
  );
}
