import { RotateCcw } from "lucide-react";
import { ExportButton } from "@/components/export/export-button";
import { CenteredPage } from "@/components/layout/centered-page";
import { ErrorNote } from "@/components/layout/error-note";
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

// A deleted Space within its grace period: when it disappears for good, and for Owners the way back.
export function DeletedSpace({ space, deletion }: DeletedSpaceProps) {
  const messages = useMessages();
  const locale = useLocale();
  const { restore, busy, error } = useRestoreSpace(space);
  return (
    <CenteredPage
      title={messages.space.deleted.title(space.name)}
      testId="deleted-space"
      media={
        <div className="flex items-center gap-3">
          <SpaceIcon id={space.id} name={space.name} icon={space.icon} src={space.iconUrl} size="lg" />
          <Badge variant="danger">{messages.space.deleted.badge}</Badge>
        </div>
      }
    >
      <p className="text-muted" data-testid="deleted-space-purge" data-purge-at={deletion.purgeAt}>
        {messages.space.deleted.text(formatDate(locale, deletion.purgeAt))}
      </p>
      {error !== null && (
        <ErrorNote
          error={error}
          testId="restore-error"
          overrides={{ limit_reached: messages.space.deleted.limitReached(LIMITS.spacesPerAccount) }}
        />
      )}
      {canDeleteSpace(space.membership.role) && (
        <div>
          <Button onClick={restore} disabled={busy} aria-busy={busy} data-testid="restore-space">
            <RotateCcw aria-hidden="true" />
            {busy ? messages.space.deleted.restoring : messages.space.deleted.restore}
          </Button>
        </div>
      )}
      {canExportSpace(space.membership.role) && (
        <ExportButton
          target={{ kind: "space", spaceId: space.id }}
          label={messages.space.deleted.export}
          testId="deleted-space-export"
        />
      )}
    </CenteredPage>
  );
}
