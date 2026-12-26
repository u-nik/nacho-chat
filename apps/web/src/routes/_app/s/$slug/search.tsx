import { createFileRoute } from "@tanstack/react-router";
import { ContentPage } from "@/components/layout/content-page";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { SearchForm } from "@/components/search/search-form";
import { SearchResults } from "@/components/search/search-results";
import { useSpace } from "@/components/space/use-active-space";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";

// A URL value as text: whoever writes "2026" there by hand does not mean a number.
const text = z.union([z.string(), z.number(), z.boolean()]).transform(String).optional().catch(undefined);

// The search is in the URL: it survives a reload and can be shared. Whatever does not fit there counts as not given.
const searchSchema = z.object({
  q: text,
  in: z.uuid().optional().catch(undefined),
  by: z.uuid().optional().catch(undefined),
  since: z.iso.date().optional().catch(undefined),
  until: z.iso.date().optional().catch(undefined),
  files: z.literal(true).optional().catch(undefined),
  links: z.literal(true).optional().catch(undefined),
  threads: z.literal(true).optional().catch(undefined),
  sort: z.literal("relevance").optional().catch(undefined),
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
