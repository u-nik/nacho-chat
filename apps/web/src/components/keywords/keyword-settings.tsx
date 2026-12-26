import { useQuery } from "@tanstack/react-query";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Section } from "@/components/layout/section";
import { clientError } from "@/lib/api/errors";
import { keywordQueries } from "@/lib/queries/keywords";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { KeywordForm } from "./keyword-form";

// The words the person wants to hear of in the Space (specification 3.14): theirs alone, whatever their role.
export function KeywordSettings({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.keywords;
  const { data: list, error, isPending, refetch } = useQuery(keywordQueries.list(space.id));
  return (
    <Section title={texts.section} description={texts.sectionText} testId="keywords">
      {isPending ? (
        <p role="status" className="text-muted" data-testid="keywords-pending">
          {messages.loading}
        </p>
      ) : list == null ? (
        // null comes from a pod of the previous release: the next try reaches one that knows the route.
        <ErrorPanel error={error ?? clientError("unknown", "No keywords")} onRetry={() => void refetch()} />
      ) : (
        <KeywordForm space={space} list={list} />
      )}
    </Section>
  );
}
