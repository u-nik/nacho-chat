import { useQuery } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { tokenExpired } from "@/lib/bots";
import { formatDate } from "@/lib/format";
import { botQueries } from "@/lib/queries/bots";
import { useLocale, useMessages } from "@/messages";
import type { Bot, BotToken, Space } from "@/types";

interface TokenListProps {
  space: Space;
  bot: Bot;
  busy: boolean;
  onRevoke: (token: BotToken) => void;
}

// The tokens of a bot that are not revoked, with their scopes, their expiry and when they were last used.
export function TokenList({ space, bot, busy, onRevoke }: TokenListProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.integrations.tokens;
  const query = useQuery(botQueries.tokens(space.id, bot.id));
  const now = new Date();

  if (query.isPending) {
    return (
      <p role="status" className="text-caption text-muted" data-testid="tokens-pending">
        {messages.loading}
      </p>
    );
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  if (query.data.items.length === 0) {
    return (
      <p className="text-caption text-muted" data-testid="tokens-empty">
        {texts.empty}
      </p>
    );
  }
  return (
    <ul className="flex flex-col divide-y divide-border" data-testid="token-list">
      {query.data.items.map((token) => {
        const expired = tokenExpired(token, now);
        return (
          <li
            key={token.id}
            className="flex flex-wrap items-center gap-3 py-3"
            data-testid="token-row"
            data-token-id={token.id}
            data-name={token.name}
            data-expired={expired}
          >
            <KeyRound aria-hidden="true" className="size-4 shrink-0 text-muted" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <p className="flex flex-wrap items-center gap-2">
                <span className="truncate text-label">{token.name}</span>
                {expired && token.expiresAt != null && (
                  <Badge variant="warning" data-testid="token-expired">
                    {texts.expired({ date: formatDate(locale, token.expiresAt) })}
                  </Badge>
                )}
              </p>
              <ul className="flex flex-wrap gap-1" aria-label={texts.scopes}>
                {token.scopes.map((scope) => (
                  <li key={scope}>
                    <Badge variant="muted" className="font-mono" data-testid="token-scope-badge">
                      {scope}
                    </Badge>
                  </li>
                ))}
              </ul>
              <p className="text-caption text-muted">
                {[
                  texts.created({ date: formatDate(locale, token.createdAt) }),
                  expired
                    ? null
                    : token.expiresAt == null
                      ? texts.noExpiry
                      : texts.expires({ date: formatDate(locale, token.expiresAt) }),
                  token.lastUsedAt == null
                    ? texts.neverUsed
                    : texts.lastUsed({ date: formatDate(locale, token.lastUsedAt) }),
                ]
                  .filter((part) => part !== null)
                  .join(" · ")}
              </p>
            </div>
            <Button
              variant="dangerGhost"
              size="sm"
              disabled={busy}
              onClick={() => onRevoke(token)}
              data-testid="token-revoke"
            >
              {texts.revoke}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
