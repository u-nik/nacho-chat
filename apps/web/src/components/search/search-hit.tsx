import { MessageExcerpt } from "@/components/message/message-excerpt";
import type { Conversation, SearchResult, Space } from "@/types";

interface SearchHitProps {
  space: Space;
  hit: SearchResult;
  // The match's conversation, as far as the person's list knows it, and its name.
  conversation: Conversation | undefined;
  conversationName: string | null;
  now: Date;
}

// A search match: the message with the words that matched.
export function SearchHit({ hit, ...place }: SearchHitProps) {
  return (
    <li>
      <MessageExcerpt message={hit.message} matches={hit.matches} testId="search-hit" {...place} />
    </li>
  );
}
