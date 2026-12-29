import { RotateCcw } from "lucide-react";
import { ExportButton } from "@/components/export/export-button";
import { CenteredPage } from "@/components/layout/centered-page";
import { ErrorNote } from "@/components/layout/error-note";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { formatDate } from "@/lib/format";
import { canDeleteSpace, canExportSpace } from "@/lib/permissions";
import { useLocale, useMessages } from "@/messages";
import type { Schema, Space } from "@/types";
import { SpaceIcon } from "./space-icon";
import { useRestoreSpace } from "./use-restore-space";

interface DeletedSpaceProps {
  space: Space;
  deletion: Schema<"SpaceDeletion">;
}

// A deleted Space: within its grace period when it disappears for good, and for Owners the way back; once its removal has
// begun, that there is none any more.
export function DeletedSpace({ space, deletion }: DeletedSpaceProps) {
  const messages = useMessages();
  const locale = useLocale();
  const { restore, busy, error } = useRestoreSpace(space);
  // A server of the previous release does not send the field.
  const removing = deletion.purgeStartedAt != null;
  return (
    <CenteredPage
      title={messages.space.deleted.title({ name: space.name })}
      testId="deleted-space"
      media={
        <div className="flex items-center gap-3">
          <SpaceIcon id={space.id} name={space.name} icon={space.icon} src={space.iconUrl} size="lg" />
          <Badge variant="danger">{messages.space.deleted.badge}</Badge>
        </div>
      }
    >
      <FocusKeeper className="gap-4">
        <p
          className="text-muted"
          data-testid="deleted-space-purge"
          data-purge-at={deletion.purgeAt}
          data-removing={removing}
        >
          {removing
            ? messages.space.deleted.removing
            : messages.space.deleted.text({ date: formatDate(locale, deletion.purgeAt) })}
        </p>
        {error !== null && !removing && (
          <ErrorNote
            error={error}
            testId="restore-error"
            overrides={{ limit_reached: messages.space.deleted.limitReached({ perAccount: LIMITS.spacesPerAccount }) }}
          />
        )}
        {!removing && canDeleteSpace(space.membership.role) && (
          <div>
            <Button onClick={restore} disabled={busy} aria-busy={busy} data-testid="restore-space">
              <RotateCcw aria-hidden="true" />
              {busy ? messages.space.deleted.restoring : messages.space.deleted.restore}
            </Button>
          </div>
        )}
        {!removing && canExportSpace(space.membership.role) && (
          <ExportButton
            target={{ kind: "space", spaceId: space.id }}
            label={messages.space.deleted.export}
            testId="deleted-space-export"
          />
        )}
      </FocusKeeper>
    </CenteredPage>
  );
}
