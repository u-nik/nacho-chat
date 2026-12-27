import type { Schema } from "../types/schema.ts";
import { botNameProblem } from "./bots.ts";
import { canAddToChannel, canManageBots } from "./permissions.ts";
import { canPostAs } from "./posting.ts";
import { trimSpace } from "./text.ts";

// Incoming webhooks (specification 3.23). The checks mirror the server's and are never stricter.

type Role = Schema<"Role">;
type IncomingWebhook = Schema<"IncomingWebhook">;

export interface WebhookRights {
  // See the webhooks of the channel, revoke them: whoever may manage bots.
  manage: boolean;
  // Replace the address of one: whoever may also post in the channel (3.5).
  reissue: boolean;
  // Create one: whoever may also add others to the channel, as long as it is not archived.
  create: boolean;
}

export function webhookRights(
  role: Role,
  settings: { membersMayManageBots?: boolean },
  channel: Pick<Schema<"Conversation">, "kind" | "membership" | "archivedAt" | "postingRestricted">,
): WebhookRights {
  const isChannel = channel.kind === "public" || channel.kind === "private";
  const manage = isChannel && canManageBots(role, settings);
  const reissue = manage && canPostAs(role, channel);
  return {
    manage,
    reissue,
    create:
      reissue &&
      channel.archivedAt === null &&
      canAddToChannel(role, channel.membership !== null, channel.kind === "public"),
  };
}

export type WebhookState = "active" | "inactive" | "revoked";

// Revoked is for good; inactive while it posts nothing, for one of the reasons of webhookPause.
export function webhookState(
  webhook: Pick<IncomingWebhook, "active" | "revokedAt" | "bot">,
  channel: { archivedAt: string | null },
): WebhookState {
  if (webhook.revokedAt !== null) {
    return "revoked";
  }
  return webhookPause(webhook, channel) === null ? "active" : "inactive";
}

// Why a webhook that is not revoked posts nothing (3.23): its bot was removed from the Space, for good; the channel is
// archived, until it is restored; or the bot is no longer in the channel, until somebody adds it again. Null while it
// posts. The archive comes from the channel, which the page keeps current, not from the list, which may be older.
export type WebhookPause = "botRemoved" | "archived" | "botAway";

export function webhookPause(
  webhook: Pick<IncomingWebhook, "active" | "revokedAt" | "bot">,
  channel: { archivedAt: string | null },
): WebhookPause | null {
  if (webhook.revokedAt !== null) {
    return null;
  }
  if (webhook.bot.status !== "active") {
    return "botRemoved";
  }
  if (channel.archivedAt !== null) {
    return "archived";
  }
  return webhook.active ? null : "botAway";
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
  return curlCall(url, { text });
}

// A POST of one JSON object to an address, ready for a terminal: an incoming webhook's text, a workflow's variables.
export function curlCall(url: string, body: Readonly<Record<string, string>>): string {
  return [
    "curl -X POST",
    `  -H ${shellQuoted("Content-Type: application/json")}`,
    `  -d ${shellQuoted(JSON.stringify(body))}`,
    `  ${shellQuoted(url)}`,
  ].join(" \\\n");
}
