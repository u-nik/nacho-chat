import { createFileRoute } from "@tanstack/react-router";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { SearchForm } from "@/components/search/search-form";
import { SearchResults } from "@/components/search/search-results";
import { useSpace } from "@/components/space/use-active-space";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";

// Ein Wert der Adresse als Text: Wer „2026“ von Hand dorthin schreibt, meint keine Zahl.
const text = z.union([z.string(), z.number(), z.boolean()]).transform(String).optional().catch(undefined);

// Die Suche steht in der Adresse: Sie übersteht Neuladen und lässt sich teilen. Was dort nicht passt, gilt als nicht angegeben.
const searchSchema = z.object({
  q: text,
  in: z.uuid().optional().catch(undefined),
  by: z.uuid().optional().catch(undefined),
  since: z.iso.date().optional().catch(undefined),
  until: z.iso.date().optional().catch(undefined),
  files: z.literal(true).optional().catch(undefined),
});

export const Route = createFileRoute("/_app/s/$slug/search")({
  validateSearch: searchSchema,
  component: SearchRoute,
});

function SearchRoute() {
  const texts = useMessages().search;
  const space = useSpace();
  return (
    <ContentPage title={texts.title} description={texts.description} testId="search" context={space.name}>
      <div className="flex flex-col gap-6">
        <SearchForm space={space} />
        <FocusKeeper testId="search-region">
          <SearchResults space={space} />
        </FocusKeeper>
      </div>
    </ContentPage>
  );
}
