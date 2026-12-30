import { Trash2 } from "lucide-react";
import { useState } from "react";
import { ExportButton } from "@/components/export/export-button";
import { CenteredPage } from "@/components/layout/centered-page";
import { Fact } from "@/components/layout/fact";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { DeleteSpaceDialog } from "@/components/settings/delete-space-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { canDeleteSpace, canExportSpace } from "@/lib/permissions";
import { useLocale, useMessages } from "@/messages";
import type { Schema, Space } from "@/types";
import { SpaceIcon } from "./space-icon";

interface SuspendedSpaceProps {
  space: Space;
  suspension: Schema<"SpaceSuspension">;
}

// A Space that a platform admin has suspended (specification 3.37): to its members it is out of reach, its owners read
// why and can still take their data with them or delete it.
export function SuspendedSpace({ space, suspension }: SuspendedSpaceProps) {
  const messages = useMessages();
  const locale = useLocale();
  const [deleting, setDeleting] = useState(false);
  const texts = messages.space.suspended;
  // The server tells the reason to owners only.
  const { reason } = suspension;
  return (
    <CenteredPage
      title={texts.title({ name: space.name })}
      testId="suspended-space"
      media={
        <div className="flex items-center gap-3">
          <SpaceIcon id={space.id} name={space.name} icon={space.icon} src={space.iconUrl} size="lg" />
          <Badge variant="warning">{texts.badge}</Badge>
        </div>
      }
    >
      <FocusKeeper className="gap-4">
        <p className="text-muted" data-testid="suspended-space-text">
          {reason === undefined ? texts.text : texts.ownerText({ date: formatDate(locale, suspension.suspendedAt) })}
        </p>
        {reason !== undefined && (
          <dl>
            <Fact term={texts.reason} testId="suspended-space-reason">
              <span className="whitespace-pre-wrap">{reason}</span>
            </Fact>
          </dl>
        )}
        {canExportSpace(space.membership.role) && (
          <ExportButton
            target={{ kind: "space", spaceId: space.id }}
            label={texts.export}
            testId="suspended-space-export"
          />
        )}
        {canDeleteSpace(space.membership.role) && (
          <div>
            <Button variant="danger" onClick={() => setDeleting(true)} data-testid="suspended-space-delete">
              <Trash2 aria-hidden="true" />
              {messages.settings.danger.deleteButton}
            </Button>
            <DeleteSpaceDialog space={space} open={deleting} onOpenChange={setDeleting} />
          </div>
        )}
      </FocusKeeper>
    </CenteredPage>
  );
}
