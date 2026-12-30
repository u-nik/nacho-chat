import { Trash2 } from "lucide-react";
import { useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { Button } from "@/components/ui/button";
import { SPACE_RESTORE_DAYS } from "@/constants/limits";
import { formatDate } from "@/lib/format";
import { useLocale, useMessages } from "@/messages";
import type { PlatformSpace } from "@/types";
import { DeletePlatformSpaceForm } from "./delete-platform-space-form";

interface SpaceDeletionProps {
  space: PlatformSpace;
  // Where focus goes when the button that opened the dialog has disappeared.
  fallbackFocus: () => HTMLElement | null;
}

// Starts the deletion of a Space as its owners could; once it is deleted, until when it can be restored. Only they
// restore it.
export function SpaceDeletion({ space, fallbackFocus }: SpaceDeletionProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.administration.deletion;
  const dialog = messages.settings.danger.dialog;
  const [open, setOpen] = useState(false);
  const { deletion } = space;
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-4 rounded-surface border border-danger p-4"
      data-testid="platform-deletion"
      data-deleted={deletion !== null}
    >
      <div className="flex min-w-48 flex-1 flex-col gap-1">
        <p className="text-label">{texts.title}</p>
        <p className="text-caption text-muted">
          {deletion === null
            ? texts.text({ count: SPACE_RESTORE_DAYS })
            : deletion.purgeStartedAt == null
              ? texts.deleted({ date: formatDate(locale, deletion.purgeAt) })
              : texts.removing}
        </p>
      </div>
      {deletion === null && (
        <Button variant="danger" onClick={() => setOpen(true)} data-testid="delete-space">
          <Trash2 aria-hidden="true" />
          {texts.button}
        </Button>
      )}
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={dialog.title({ name: space.name })}
        description={dialog.text({ count: SPACE_RESTORE_DAYS })}
        size="md"
        testId="delete-space-dialog"
        fallbackFocus={fallbackFocus}
      >
        <DeletePlatformSpaceForm space={space} />
      </FormDialog>
    </div>
  );
}
