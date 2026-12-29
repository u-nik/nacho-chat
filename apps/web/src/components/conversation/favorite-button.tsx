import { Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { useFavorite } from "./use-favorite";

interface FavoriteButtonProps {
  space: Space;
  conversation: Conversation;
  // The button says what it is next to its star, in the channel's dialog.
  labelled?: boolean;
}

// The star before the name in a conversation's header and first among the quick buttons of a channel's dialog, filled
// for a favorite. In the header of a narrow window the menu does the same alone (FavoriteItem).
export function FavoriteButton({ space, conversation, labelled = false }: FavoriteButtonProps) {
  const texts = useMessages().favorites;
  const { favorite, toggle } = useFavorite(space, conversation);
  if (favorite === null) {
    return null;
  }
  return (
    <Button
      variant={labelled ? "secondary" : "ghost"}
      size={labelled ? "sm" : "icon"}
      className={cn(!labelled && "-ml-2 shrink-0 text-muted hover:text-foreground aria-pressed:text-foreground")}
      // The name stays, `aria-pressed` says which of the two it is.
      aria-label={labelled ? undefined : texts.button}
      aria-pressed={favorite}
      title={favorite ? texts.remove : texts.add}
      onClick={toggle}
      data-testid="conversation-favorite"
    >
      <Star aria-hidden="true" className={cn(favorite && "fill-current")} />
      {labelled && texts.button}
    </Button>
  );
}
