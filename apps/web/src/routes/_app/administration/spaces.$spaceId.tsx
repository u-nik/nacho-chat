import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useRef } from "react";
import { SpaceDeletion } from "@/components/administration/space-deletion";
import { SpaceFacts } from "@/components/administration/space-facts";
import { SpaceOwners } from "@/components/administration/space-owners";
import { SpaceSuspension } from "@/components/administration/space-suspension";
import { ContentPage } from "@/components/layout/content-page";
import { ErrorPanel } from "@/components/layout/error-panel";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { LoadingLines } from "@/components/layout/loading-lines";
import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import { buttonVariants } from "@/components/ui/button";
import { hasErrorCode } from "@/lib/api/errors";
import { administrationQueries } from "@/lib/queries/administration";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/administration/spaces/$spaceId")({
  // No loader: the server records each look at a Space. Hovering over a link is none, and neither is a dialog that opens
  // on the page and adds a step to its history.
  component: PlatformSpacePage,
});

// One Space of the installation, for a platform admin: its numbers, its owners, and what an operator may do about it.
function PlatformSpacePage() {
  const messages = useMessages();
  const { spaceId } = Route.useParams();
  const texts = messages.administration.space;
  const query = useQuery(administrationQueries.space(spaceId));
  const region = useRef<HTMLDivElement>(null);
  const fallbackFocus = () => region.current;
  // Once the Space is gone, what was known about it is no longer shown.
  const detail = query.isError ? undefined : query.data;
  const back = (
    <Link
      to="/administration"
      className={buttonVariants({ variant: "secondary", size: "sm" })}
      data-testid="platform-space-back"
    >
      <ArrowLeft aria-hidden="true" />
      {texts.back}
    </Link>
  );
  const removing = detail?.space.deletion?.purgeStartedAt != null;
  return (
    <ContentPage
      title={detail?.space.name ?? texts.title}
      description={texts.description}
      testId="platform-space"
      context={messages.administration.title}
      actions={back}
    >
      <FocusKeeper ref={region} className="gap-12" testId="platform-space-region">
        {query.isPending ? (
          <LoadingLines label={messages.loading} testId="platform-space-pending" />
        ) : detail === undefined ? (
          hasErrorCode(query.error, "not_found") ? (
            <Notice tone="warning" title={texts.notFoundTitle} testId="platform-space-not-found">
              {texts.notFound}
            </Notice>
          ) : (
            <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />
          )
        ) : (
          <>
            <SpaceFacts space={detail.space} />
            <SpaceOwners owners={detail.owners} />
            <Section title={texts.actions} testId="platform-space-actions">
              {/* Once its removal has begun, nothing can be done about it any more. */}
              {!removing && <SpaceSuspension space={detail.space} fallbackFocus={fallbackFocus} />}
              <SpaceDeletion space={detail.space} fallbackFocus={fallbackFocus} />
            </Section>
          </>
        )}
      </FocusKeeper>
    </ContentPage>
  );
}
