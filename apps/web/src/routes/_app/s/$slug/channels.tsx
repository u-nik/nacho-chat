import { createFileRoute } from "@tanstack/react-router";
import { ChannelBrowser } from "@/components/channel/channel-browser";
import { ContentPage } from "@/components/layout/content-page";
import { useSpace } from "@/components/space/use-active-space";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";

// The search is in the URL: it survives a reload and can be shared. Whatever is not text there counts as no search.
const searchSchema = z.object({
  query: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/_app/s/$slug/channels")({
  validateSearch: searchSchema,
  component: Channels,
});

function Channels() {
  const texts = useMessages().channel.browse;
  const space = useSpace();
  return (
    <ContentPage title={texts.title} description={texts.description} testId="channels" context={space.name}>
      <ChannelBrowser space={space} />
    </ContentPage>
  );
}
