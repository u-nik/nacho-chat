import { Ban } from "lucide-react";
import { useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { Button } from "@/components/ui/button";
import { formatMoment } from "@/lib/format";
import { useLocale, useMessages } from "@/messages";
import type { PlatformSpace } from "@/types";
import { SuspensionForm } from "./suspension-form";
import { useLiftSuspension } from "./use-lift-suspension";

interface SpaceSuspensionProps {
  space: PlatformSpace;
  // Where focus goes when the button that opened a dialog has given way to others.
  fallbackFocus: () => HTMLElement | null;
}

// Suspends a Space; while it is suspended, since when and why, with the way back.
export function SpaceSuspension({ space, fallbackFocus }: SpaceSuspensionProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.administration.suspension;
  const [open, setOpen] = useState(false);
  const { lift, busy } = useLiftSuspension(space, fallbackFocus);
  const { suspension } = space;
  const { title, text } =
    suspension === null
      ? { title: texts.dialog.title({ name: space.name }), text: texts.dialog.text }
      : { title: texts.changeDialog.title, text: texts.changeDialog.text({ name: space.name }) };
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-4 rounded-surface border border-border p-4"
      data-testid="platform-suspension"
      data-suspended={suspension !== null}
    >
      <div className="flex min-w-48 flex-1 flex-col gap-1">
        <p className="text-label">
          {suspension === null
            ? texts.title
            : texts.activeTitle({ date: formatMoment(locale, suspension.suspendedAt) })}
        </p>
        {suspension === null ? (
          <p className="text-caption text-muted">{texts.text}</p>
        ) : (
          <p
            className="text-caption wrap-anywhere whitespace-pre-wrap text-muted"
            data-testid="platform-suspension-reason"
          >
            {suspension.reason}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {suspension === null ? (
          <Button variant="secondary" onClick={() => setOpen(true)} data-testid="suspend-space">
            <Ban aria-hidden="true" />
            {texts.button}
          </Button>
        ) : (
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setOpen(true)} data-testid="change-suspension">
              {texts.change}
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              aria-busy={busy}
              onClick={() => void lift()}
              data-testid="lift-suspension"
            >
              {texts.lift}
            </Button>
          </>
        )}
      </div>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={title}
        description={text}
        size="md"
        testId="suspension-dialog"
        fallbackFocus={fallbackFocus}
      >
        <SuspensionForm space={space} />
      </FormDialog>
    </div>
  );
}
