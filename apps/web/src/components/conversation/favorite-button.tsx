import { Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { useFavorite } from "./use-favorite";

// The star before the name in a conversation's header, filled for a favorite. In a narrow window the menu does the same
// alone (FavoriteItem).
export function FavoriteButton({ space, conversation }: { space: Space; conversation: Conversation }) {
  const texts = useMessages().favorites;
  const { favorite, toggle } = useFavorite(space, conversation);
  if (favorite === null) {
    return null;
  }
  return (
    <Button
      variant="ghost"
      size="icon"
      className="-ml-2 shrink-0 text-muted hover:text-foreground aria-pressed:text-foreground"
      // The name stays, `aria-pressed` says which of the two it is.
      aria-label={texts.button}
      aria-pressed={favorite}
      title={favorite ? texts.remove : texts.add}
      onClick={toggle}
      data-testid="conversation-favorite"
    >
      <Star aria-hidden="true" className={cn(favorite && "fill-current")} />
    </Button>
  );
}
