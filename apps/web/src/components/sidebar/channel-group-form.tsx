import { useEffect, useId, useRef, useState } from "react";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { Button } from "@/components/ui/button";
import { DialogClose } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { LIMITS } from "@/constants/limits";
import { type FieldErrorCode, fieldErrorCode } from "@/lib/api/errors";
import { channelGroupNameProblem } from "@/lib/channel-groups";
import { trimSpace } from "@/lib/text";
import { useMessages } from "@/messages";
import type { SaveResult } from "./use-channel-groups";

interface ChannelGroupFormProps {
  initial?: string;
  submitLabel: string;
  onSubmit: (name: string) => Promise<SaveResult>;
  // Once the name is saved; inline also on cancelling.
  onClose: () => void;
  // In a FormDialog, cancelling and Escape go through the dialog: with a name typed it asks first, while saving it
  // stays open.
  inDialog?: boolean;
  testId: string;
}

// Tells the surrounding FormDialog about the form; the hook works only inside one.
function DialogGuard({ dirty, busy }: { dirty: boolean; busy: boolean }) {
  useFormDialogGuard({ dirty, busy });
  return null;
}

// The small form for a group's name: inline in the sidebar, for a new group and for renaming one (Escape cancels), and
// in the dialog of "Move to group". It checks the name like the server and shows what is wrong at the field. While it
// saves, it cannot be cancelled: a name the server refuses would otherwise go without a word.
export function ChannelGroupForm({
  initial = "",
  submitLabel,
  onSubmit,
  onClose,
  inDialog = false,
  testId,
}: ChannelGroupFormProps) {
  const messages = useMessages();
  const texts = messages.sidebar.groups;
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  // Errors at the field appear only after the first attempt to save.
  const [checked, setChecked] = useState(false);
  const [refused, setRefused] = useState<FieldErrorCode | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const trimmed = trimSpace(name);
  const problem = checked ? (channelGroupNameProblem(trimmed) ?? refused) : null;
  const error =
    problem === null
      ? null
      : problem === "too_long"
        ? texts.tooLong(LIMITS.channelGroupNameLength)
        : messages.fieldErrors[problem];
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  return (
    <form
      className="flex flex-col gap-2 px-1"
      noValidate
      data-testid={testId}
      onSubmit={async (event) => {
        event.preventDefault();
        setChecked(true);
        if (busy || channelGroupNameProblem(trimmed) !== null) {
          return;
        }
        setBusy(true);
        const result = await onSubmit(trimmed);
        setBusy(false);
        if (result.saved) {
          onClose();
        } else {
          setRefused(fieldErrorCode(result.error, "name"));
        }
      }}
      onKeyDown={(event) => {
        if (!inDialog && event.key === "Escape") {
          event.stopPropagation();
          if (!busy) {
            onClose();
          }
        }
      }}
    >
      {inDialog && <DialogGuard dirty={trimmed !== trimSpace(initial)} busy={busy} />}
      <Input
        ref={input}
        aria-label={texts.name}
        aria-invalid={error === null ? undefined : true}
        aria-describedby={error === null ? undefined : errorId}
        placeholder={texts.name}
        value={name}
        // The contract counts characters; one takes up to two units in the field.
        maxLength={LIMITS.channelGroupNameLength * 2}
        onChange={(event) => {
          // Whoever keeps typing has seen what the server said about the last attempt.
          setRefused(null);
          setName(event.target.value);
        }}
        data-autofocus
        data-testid="channel-group-name-input"
      />
      {error !== null && (
        <p
          id={errorId}
          role="alert"
          className="text-caption text-danger"
          data-code={problem}
          data-testid="channel-group-name-error"
        >
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        {inDialog ? (
          <DialogClose asChild>
            <Button type="button" variant="ghost" size="sm" disabled={busy} data-testid="channel-group-cancel">
              {texts.cancel}
            </Button>
          </DialogClose>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={onClose}
            data-testid="channel-group-cancel"
          >
            {texts.cancel}
          </Button>
        )}
        <Button type="submit" size="sm" disabled={busy} data-testid="channel-group-submit">
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
