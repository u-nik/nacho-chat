import { createFileRoute } from "@tanstack/react-router";
import { BotList } from "@/components/integrations/bot-list";
import { CommandList } from "@/components/integrations/command-list";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import { useSpace } from "@/components/space/use-active-space";
import { LIMITS } from "@/constants/limits";
import { can } from "@/lib/permissions";
import { publicConfig } from "@/lib/public-config";
import { botQueries } from "@/lib/queries/bots";
import { customCommandQueries } from "@/lib/queries/custom-commands";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/integrations")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    if (space !== null && isInUse(space) && can(space, "integrations.manage")) {
      await Promise.all([
        context.queryClient.prefetchInfiniteQuery(botQueries.list(space.id)),
        context.queryClient.prefetchQuery(customCommandQueries.list(space.id)),
      ]);
    }
  },
  component: Integrations,
});

// The bots of the Space with their tokens (3.22) and its own slash commands (3.10), for whoever may manage bots.
function Integrations() {
  const messages = useMessages();
  const space = useSpace();
  const texts = messages.integrations;
  return (
    <ContentPage title={texts.title} description={texts.description} testId="integrations" context={space.name}>
      {can(space, "integrations.manage") ? (
        <>
          <Section title={texts.bots.title} description={texts.bots.text({ max: LIMITS.botsPerSpace })}>
            <p className="flex flex-wrap items-baseline gap-x-2 text-caption text-muted">
              <span>{texts.spaceId}</span>
              <span className="font-mono text-foreground select-all" data-testid="integrations-space-id">
                {space.id}
              </span>
              <span>{texts.spaceIdHint}</span>
            </p>
            <FocusKeeper testId="bots-region">
              <BotList space={space} />
            </FocusKeeper>
          </Section>
          <Section
            title={texts.commands.title}
            description={texts.commands.text({ max: LIMITS.customCommandsPerSpace })}
          >
            {!publicConfig.outboundIntegrations && (
              <Notice tone="warning" testId="commands-integrations-off">
                {texts.commands.integrationsOff}
              </Notice>
            )}
            <FocusKeeper testId="commands-region">
              <CommandList space={space} />
            </FocusKeeper>
          </Section>
        </>
      ) : (
        <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
          {messages.noAccess.integrations}
        </Notice>
      )}
    </ContentPage>
  );
}
