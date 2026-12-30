import { createFileRoute } from "@tanstack/react-router";
import { AccountLookup } from "@/components/administration/account-lookup";
import { SpaceBrowser } from "@/components/administration/space-browser";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";

// The search is in the URL: whoever comes back from a Space finds the list as it was.
const searchSchema = z.object({
  query: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/_app/administration/")({
  validateSearch: searchSchema,
  component: Administration,
});

function Administration() {
  const texts = useMessages().administration;
  return (
    <ContentPage title={texts.title} description={texts.description} testId="administration">
      <Notice testId="administration-recorded">{texts.recorded}</Notice>
      <Section title={texts.account.title} description={texts.account.description} testId="account-lookup">
        <AccountLookup />
      </Section>
      <Section title={texts.spaces.title} description={texts.spaces.description}>
        <FocusKeeper>
          <SpaceBrowser />
        </FocusKeeper>
      </Section>
    </ContentPage>
  );
}
