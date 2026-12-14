import { KeyRound, Pencil, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { Avatar } from "@/components/account/avatar";
import { Area } from "@/components/layout/area";
import { BotBadge } from "@/components/members/bot-badge";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { Bot, Space } from "@/types";
import { BotDialog } from "./bot-dialog";
import { SubscriptionList } from "./subscription-list";
import { TokenDialog } from "./token-dialog";
import { TokenList } from "./token-list";
import type { useBotActions } from "./use-bot-actions";

interface BotCardProps {
  space: Space;
  bot: Bot;
  actions: ReturnType<typeof useBotActions>;
}

// One bot with what can be done about it, its tokens and its event subscriptions.
export function BotCard({ space, bot, actions }: BotCardProps) {
  const messages = useMessages();
  const texts = messages.integrations;
  const [editing, setEditing] = useState(false);
  const [creatingToken, setCreatingToken] = useState(false);
  const card = useRef<HTMLLIElement>(null);
  return (
    <li
      ref={card}
      tabIndex={-1}
      className="flex flex-col gap-4 p-4"
      data-testid="bot-card"
      data-bot-id={bot.id}
      data-name={bot.name}
    >
      <div className="flex flex-wrap items-center gap-3">
        <Avatar id={bot.id} name={bot.name} src={bot.avatarUrl} />
        <div className="flex min-w-0 flex-1 flex-col">
          <p className="flex items-center gap-2">
            <span className="truncate text-label" data-testid="bot-name">
              {bot.name}
            </span>
            <BotBadge kind="bot" />
          </p>
          {bot.description !== "" && (
            <p className="truncate text-caption text-muted" data-testid="bot-description">
              {bot.description}
            </p>
          )}
          <p className="flex flex-wrap items-baseline gap-x-2 text-caption text-muted">
            <span>{texts.botId}</span>
            <span className="font-mono select-all" data-testid="bot-id">
              {bot.id}
            </span>
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button variant="ghost" size="sm" onClick={() => setEditing(true)} data-testid="bot-edit">
            <Pencil aria-hidden="true" />
            {texts.edit.button}
          </Button>
          <Button
            variant="dangerGhost"
            size="sm"
            disabled={actions.busy}
            onClick={() => actions.remove(bot)}
            data-testid="bot-remove"
          >
            <Trash2 aria-hidden="true" />
            {texts.remove.button}
          </Button>
        </div>
      </div>
      <div className="flex flex-col gap-2 border-t border-border pt-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-label">{texts.tokens.title}</h3>
          <Button variant="secondary" size="sm" onClick={() => setCreatingToken(true)} data-testid="token-create">
            <KeyRound aria-hidden="true" />
            {texts.tokens.create}
          </Button>
        </div>
        <Area
          pending={
            <p role="status" className="text-caption text-muted">
              {messages.loading}
            </p>
          }
        >
          <TokenList space={space} bot={bot} busy={actions.busy} onRevoke={(token) => actions.revoke(bot, token)} />
        </Area>
      </div>
      <div className="border-t border-border pt-3">
        <Area
          pending={
            <p role="status" className="text-caption text-muted">
              {messages.loading}
            </p>
          }
        >
          <SubscriptionList space={space} bot={bot} />
        </Area>
      </div>
      <BotDialog space={space} bot={bot} open={editing} onOpenChange={setEditing} fallbackFocus={() => card.current} />
      <TokenDialog
        space={space}
        bot={bot}
        open={creatingToken}
        onOpenChange={setCreatingToken}
        fallbackFocus={() => card.current}
      />
    </li>
  );
}
