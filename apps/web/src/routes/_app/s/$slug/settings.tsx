import { createFileRoute } from "@tanstack/react-router";
import { SpaceDomains } from "@/components/domains/space-domains";
import { Area } from "@/components/layout/area";
import { ContentPage } from "@/components/layout/content-page";
import { Notice } from "@/components/layout/notice";
import { DangerZone } from "@/components/settings/danger-zone";
import { SpaceAuditLog } from "@/components/settings/space-audit-log";
import { SpaceEmoji } from "@/components/settings/space-emoji";
import { SpaceExport } from "@/components/settings/space-export";
import { SpaceImport } from "@/components/settings/space-import";
import { SpaceRetention } from "@/components/settings/space-retention";
import { SpaceRoles } from "@/components/settings/space-roles";
import { SpaceSettingsForm } from "@/components/settings/space-settings-form";
import { SpaceStorage } from "@/components/settings/space-storage";
import { SpaceUsage } from "@/components/settings/space-usage";
import { useSpace } from "@/components/space/use-active-space";
import {
  can,
  canDeleteSpace,
  canExportSpace,
  canImportWorkspace,
  canManageDomains,
  canSetRetention,
} from "@/lib/permissions";
import { loadSpaceBySlug, spaceQueries } from "@/lib/queries/spaces";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/settings")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space) && can(space, "space.manage")) {
      // The form needs data and ETag from one response; an error appears in its area.
      await context.queryClient.prefetchQuery(spaceQueries.detail(space.id));
    }
  },
  component: Settings,
});

function Settings() {
  const messages = useMessages();
  const space = useSpace();
  const role = space.membership.role;
  return (
    <ContentPage
      title={messages.settings.title}
      description={messages.settings.description}
      testId="settings"
      context={space.name}
    >
      {can(space, "space.manage") ? (
        <>
          <Area
            pending={
              <p role="status" className="text-muted">
                {messages.loading}
              </p>
            }
          >
            <div className="flex flex-col gap-12">
              <SpaceUsage spaceId={space.id} />
              <SpaceStorage spaceId={space.id} />
              <SpaceSettingsForm spaceId={space.id} slug={space.slug} />
              {canSetRetention(role) && <SpaceRetention spaceId={space.id} />}
            </div>
          </Area>
          <SpaceRoles slug={space.slug} />
          <SpaceEmoji slug={space.slug} />
          {canManageDomains(role) && <SpaceDomains spaceId={space.id} />}
          {can(space, "audit.read") && <SpaceAuditLog slug={space.slug} />}
          {canImportWorkspace(role) && <SpaceImport slug={space.slug} />}
          {canExportSpace(role) && <SpaceExport spaceId={space.id} />}
          {canDeleteSpace(role) && <DangerZone space={space} />}
        </>
      ) : (
        <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
          {messages.noAccess.settings}
        </Notice>
      )}
    </ContentPage>
  );
}
