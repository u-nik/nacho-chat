import { createFileRoute } from "@tanstack/react-router";
import { EmailInvitationForm } from "@/components/invitations/email-invitation-form";
import { InvitationList } from "@/components/invitations/invitation-list";
import { LinkInvitationForm } from "@/components/invitations/link-invitation-form";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import { useSpace } from "@/components/space/use-active-space";
import { LIMITS } from "@/constants/limits";
import { can, canInvite } from "@/lib/permissions";
import { invitationQueries } from "@/lib/queries/invitations";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/invitations")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space) && can(space, "members.invite")) {
      await context.queryClient.prefetchInfiniteQuery(invitationQueries.list(space.id));
    }
  },
  component: Invitations,
});

function Invitations() {
  const messages = useMessages();
  const space = useSpace();
  const texts = messages.invitations;
  return (
    <ContentPage title={texts.title} description={texts.description} testId="invitations" context={space.name}>
      {canInvite(space) ? (
        <>
          <Section title={texts.email.title} description={texts.email.text({ count: LIMITS.emailInvitationDays })}>
            <EmailInvitationForm space={space} />
          </Section>
          {/* Whoever may only invite guests sends each of them an email: a link invites members, and the open
              invitations are for whoever invites those. */}
          {can(space, "members.invite") && (
            <>
              <Section title={texts.link.title} description={texts.link.text}>
                <LinkInvitationForm space={space} />
              </Section>
              <Section title={texts.list.title}>
                <FocusKeeper testId="invitations-region">
                  <InvitationList space={space} />
                </FocusKeeper>
              </Section>
            </>
          )}
        </>
      ) : (
        <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
          {messages.noAccess.invitations}
        </Notice>
      )}
    </ContentPage>
  );
}
