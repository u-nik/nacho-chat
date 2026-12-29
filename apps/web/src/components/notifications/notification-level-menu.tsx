import { Bell, BellOff, BellRing } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NOTIFICATION_LEVELS } from "@/lib/notifications";
import { useMessages } from "@/messages";
import type { Conversation, NotificationLevel, Space } from "@/types";
import { useNotificationLevel } from "./use-notification-level";

const ICONS = {
  all: BellRing,
  mentions: Bell,
  muted: BellOff,
} satisfies Record<NotificationLevel, typeof Bell>;

interface NotificationLevelMenuProps {
  space: Space;
  conversation: Conversation;
  // The button says the choice next to its icon, in the channel's dialog.
  labelled?: boolean;
}

// A conversation's level in its header: what it notifies the person about. The icon shows the choice, the button's name
// states it.
export function NotificationLevelMenu({ space, conversation, labelled = false }: NotificationLevelMenuProps) {
  const messages = useMessages();
  const texts = messages.notify.level;
  const { level, choose, pending } = useNotificationLevel(space, conversation);
  if (level === null) {
    return null;
  }
  const Icon = ICONS[level];
  // On its own, the choice reads differently than below the menu's title in some languages.
  const choice = (labelled ? messages.channelDialog.levels : texts.levels)[level];
  const label = texts.label({ level: choice });
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={label}
        title={labelled ? undefined : label}
        className={buttonVariants(labelled ? { variant: "secondary", size: "sm" } : { variant: "ghost", size: "icon" })}
        data-testid="notification-level"
        data-level={level}
      >
        <Icon aria-hidden="true" />
        {labelled && choice}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={labelled ? "start" : "end"} className="w-72" data-testid="notification-level-content">
        <DropdownMenuLabel>{texts.title}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={level}
          onValueChange={(value) => {
            // The value comes back as text; only one of the offered levels is accepted.
            const next = NOTIFICATION_LEVELS.find((entry) => entry === value);
            if (next !== undefined) {
              choose(next);
            }
          }}
        >
          {NOTIFICATION_LEVELS.map((entry) => (
            <DropdownMenuRadioItem
              key={entry}
              value={entry}
              disabled={pending}
              className="py-1"
              data-testid={`notification-level-${entry}`}
            >
              <span className="flex flex-col">
                {texts.levels[entry]}
                <span className="text-caption text-muted">{texts.hints[entry]}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
