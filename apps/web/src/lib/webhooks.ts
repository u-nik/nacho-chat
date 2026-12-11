import type { Schema } from "../types/schema.ts";
import { botNameProblem } from "./bots.ts";
import { canAddToChannel, canManageBots } from "./permissions.ts";
import { trimSpace } from "./text.ts";

// Incoming webhooks (specification 3.23). The checks mirror the server's and are never stricter.

type Role = Schema<"Role">;
type IncomingWebhook = Schema<"IncomingWebhook">;

export interface WebhookRights {
  // See the webhooks of the channel, replace their addresses, revoke them: whoever may manage bots.
  manage: boolean;
  // Create one: whoever may manage bots and add others to the channel, as long as it is not archived.
  create: boolean;
}

export function webhookRights(
  role: Role,
  settings: { membersMayManageBots?: boolean },
  channel: { kind: Schema<"ConversationKind">; membership: unknown; archivedAt: string | null },
): WebhookRights {
  const isChannel = channel.kind === "public" || channel.kind === "private";
  const manage = isChannel && canManageBots(role, settings);
  return {
    manage,
    create:
      manage &&
      channel.archivedAt === null &&
      canAddToChannel(role, channel.membership !== null, channel.kind === "public"),
  };
}

export type WebhookState = "active" | "inactive" | "revoked";

// Revoked is for good; inactive until somebody adds the bot to the channel again.
export function webhookState(webhook: Pick<IncomingWebhook, "active" | "revokedAt">): WebhookState {
  if (webhook.revokedAt !== null) {
    return "revoked";
  }
  return webhook.active ? "active" : "inactive";
}

// Why a webhook that is not revoked posts nothing (3.23): its bot was removed from the Space, the channel is archived,
// or the bot is no longer in the channel, which only lasts until somebody adds it again. Null while it posts.
export type WebhookPause = "botRemoved" | "archived" | "botAway";

export function webhookPause(
  webhook: Pick<IncomingWebhook, "active" | "revokedAt" | "bot">,
  channel: { archivedAt: string | null },
): WebhookPause | null {
  if (webhook.revokedAt !== null || webhook.active) {
    return null;
  }
  if (webhook.bot.status !== "active") {
    return "botRemoved";
  }
  return channel.archivedAt !== null ? "archived" : "botAway";
}

export interface WebhookDraft {
  // An existing bot, or NEW_BOT for one created with the webhook.
  botId: string;
  // The name of a new bot.
  name: string;
  mentionChannel: boolean;
}

export const NEW_BOT = "";

export const EMPTY_WEBHOOK_DRAFT: WebhookDraft = { botId: NEW_BOT, name: "", mentionChannel: false };

export function webhookDraftChanged(draft: WebhookDraft): boolean {
  return draft.botId !== NEW_BOT || draft.name !== "" || draft.mentionChannel;
}

// What is wrong with the name of a new bot; an existing one needs none.
export function webhookNameProblem(draft: WebhookDraft): "required" | "too_long" | null {
  return draft.botId === NEW_BOT ? botNameProblem(trimSpace(draft.name)) : null;
}

export function webhookBody(draft: WebhookDraft): Schema<"IncomingWebhookCreate"> {
  const bot = draft.botId === NEW_BOT ? { bot: { name: trimSpace(draft.name) } } : { botId: draft.botId };
  return { ...bot, mentionChannel: draft.mentionChannel };
}

// A value in single quotes for a POSIX shell: a quote inside ends the quoting, adds an escaped quote and starts again.
function shellQuoted(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

// The call a person tries the address with, ready for a terminal: a POST with a JSON body that holds the text.
export function curlExample(url: string, text: string): string {
  const body = JSON.stringify({ text });
  return [
    "curl -X POST",
    `  -H ${shellQuoted("Content-Type: application/json")}`,
    `  -d ${shellQuoted(body)}`,
    `  ${shellQuoted(url)}`,
  ].join(" \\\n");
}
