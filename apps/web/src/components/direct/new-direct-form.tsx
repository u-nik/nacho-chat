import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { MemberPicker } from "@/components/members/member-picker";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { DIRECT_OTHERS_MAX } from "@/constants/limits";
import { directChoiceLock } from "@/lib/participants";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { useNewDirectForm } from "./use-new-direct-form";

// The content of the "New direct message" dialog: one to seven other active people of the Space, searched on the
// server.
export function NewDirectForm({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.direct;
  const form = useNewDirectForm(space);
  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="new-direct-form">
      <div className="flex flex-col gap-3">
        <MemberPicker
          space={space}
          selected={form.selected}
          onToggle={form.toggle}
          full={form.full}
          disabled={form.busy}
          none={texts.none}
          noneTestId="new-direct-none"
          externals
          lockOf={(member) => {
            const lock = directChoiceLock(member, form.selected);
            return lock === null ? null : texts.externalLocks[lock];
          }}
        />
        <p
          role="status"
          className="text-caption text-muted"
          data-testid="new-direct-count"
          data-count={form.selected.length}
          data-full={form.full}
        >
          {form.full
            ? texts.full({ max: DIRECT_OTHERS_MAX })
            : texts.selected({ count: form.selected.length, max: DIRECT_OTHERS_MAX })}
        </p>
      </div>
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="new-direct-error"
          {...(form.unavailable ? { overrides: { invalid_request: texts.unavailable } } : {})}
        />
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy}>
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={form.busy}
          disabled={!form.ready}
          label={texts.submit}
          busyLabel={texts.submitting}
          data-testid="new-direct-submit"
        />
      </DialogFooter>
    </form>
  );
}
