import { Star, StarOff } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { useFavorite } from "./use-favorite";

// Marks a conversation as a favorite, or takes the star back, from its menu.
export function FavoriteItem({ space, conversation }: { space: Space; conversation: Conversation }) {
  const texts = useMessages().favorites;
  const { favorite, toggle } = useFavorite(space, conversation);
  if (favorite === null) {
    return null;
  }
  const Icon = favorite ? StarOff : Star;
  return (
    <DropdownMenuItem onSelect={toggle} data-testid="conversation-menu-favorite" data-favorite={favorite}>
      <Icon aria-hidden="true" />
      {favorite ? texts.remove : texts.add}
    </DropdownMenuItem>
  );
}
