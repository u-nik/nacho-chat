import { createFileRoute } from "@tanstack/react-router";
import { CustomEmojiList } from "@/components/custom-emoji/custom-emoji-list";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { useSpace } from "@/components/space/use-active-space";
import { seesWholeSpace } from "@/lib/permissions";
import { customEmojiQueries } from "@/lib/queries/custom-emoji";
import { loadSpaceBySlug } from "@/lib/queries/spaces";
import { isInUse } from "@/lib/spaces";
import { useMessages } from "@/messages";

export const Route = createFileRoute("/_app/s/$slug/emoji")({
  loader: async ({ context, params }) => {
    const space = await loadSpaceBySlug(context.queryClient, params.slug);
    // A guest uses the emoji of the Space but does not look after them (3.28): the page is not theirs.
    if (space !== null && isInUse(space) && seesWholeSpace(space.membership.role)) {
      // The list shows its loading and error states itself; the loader only shortens the way to it.
      await context.queryClient.prefetchQuery(customEmojiQueries.list(space.id));
    }
  },
  component: Emoji,
});

function Emoji() {
  const messages = useMessages();
  const space = useSpace();
  return (
    <ContentPage
      title={messages.customEmoji.title}
      description={messages.customEmoji.description}
      testId="emoji"
      context={space.name}
    >
      {/* Focus stays in the page when the role changes under it and the list gives way to the notice. */}
      <FocusKeeper testId="emoji-region">
        {seesWholeSpace(space.membership.role) ? (
          <CustomEmojiList space={space} />
        ) : (
          <Notice tone="warning" title={messages.noAccess.title} testId="no-access">
            {messages.noAccess.emoji}
          </Notice>
        )}
      </FocusKeeper>
    </ContentPage>
  );
}
