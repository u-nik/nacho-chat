import { Trash2 } from "lucide-react";
import { useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { Section } from "@/components/layout/section";
import { Button } from "@/components/ui/button";
import { SPACE_RESTORE_DAYS } from "@/constants/limits";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { DeleteSpaceForm } from "./delete-space-form";

// For Owners: delete the Space. The confirmation prompt asks for its address.
export function DangerZone({ space }: { space: Space }) {
  const messages = useMessages();
  const [open, setOpen] = useState(false);
  const texts = messages.settings.danger;
  return (
    <Section title={texts.title} testId="danger-zone">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-surface border border-danger p-4">
        <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
          <p className="text-label">{texts.deleteTitle}</p>
          <p className="text-caption text-muted">{texts.deleteText({ count: SPACE_RESTORE_DAYS })}</p>
        </div>
        <Button variant="danger" onClick={() => setOpen(true)} data-testid="delete-space">
          <Trash2 aria-hidden="true" />
          {texts.deleteButton}
        </Button>
      </div>
      <FormDialog
        open={open}
        onOpenChange={setOpen}
        title={texts.dialog.title({ name: space.name })}
        description={texts.dialog.text({ count: SPACE_RESTORE_DAYS })}
        size="md"
        testId="delete-space-dialog"
      >
        <DeleteSpaceForm space={space} />
      </FormDialog>
    </Section>
  );
}
