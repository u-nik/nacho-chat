import { SCOPES, type Scope, type TokenLifetime } from "../constants/bots.ts";
import { LIMITS } from "../constants/limits.ts";
import type { Schema } from "../types/schema.ts";
import { lengthOf, trimSpace } from "./text.ts";

// Bots and their tokens (specification 3.22). The checks mirror the server's and are never stricter.

// A bot's name is a name like a person's: one line, at least one character.
export function botNameProblem(name: string): "required" | "too_long" | null {
  if (name === "") {
    return "required";
  }
  return lengthOf(name) > LIMITS.botNameLength ? "too_long" : null;
}

export function botDescriptionProblem(description: string): "too_long" | null {
  return lengthOf(description) > LIMITS.botDescriptionLength ? "too_long" : null;
}

export function tokenNameProblem(name: string): "required" | "too_long" | null {
  if (name === "") {
    return "required";
  }
  return lengthOf(name) > LIMITS.tokenNameLength ? "too_long" : null;
}

export type BotDraft = {
  name: string;
  description: string;
};

export function botDraft(bot: Pick<Schema<"Bot">, "name" | "description">): BotDraft {
  return { name: bot.name, description: bot.description };
}

export function botBody(draft: BotDraft): Schema<"BotCreate"> {
  return { name: trimSpace(draft.name), description: trimSpace(draft.description) };
}

// Only what the person changed goes to the server: this keeps what others saved in the other field meanwhile.
export function botUpdate(changes: Partial<BotDraft>): Schema<"BotUpdate"> {
  return {
    ...(changes.name === undefined ? {} : { name: trimSpace(changes.name) }),
    ...(changes.description === undefined ? {} : { description: trimSpace(changes.description) }),
  };
}

export interface TokenDraft {
  name: string;
  scopes: readonly Scope[];
  lifetime: TokenLifetime;
}

// Whether the token form holds more than it started with: a name, other scopes or another lifetime. The dialog asks
// before it closes over that.
export function tokenDraftChanged(draft: TokenDraft, start: TokenDraft): boolean {
  return (
    draft.name !== start.name ||
    draft.lifetime !== start.lifetime ||
    draft.scopes.length !== start.scopes.length ||
    draft.scopes.some((scope) => !start.scopes.includes(scope))
  );
}

// What "Create token" sends: the scopes in the order of the description, and an expiry `lifetime` days from now.
export function tokenBody(draft: TokenDraft, now: Date): Schema<"BotTokenCreate"> {
  const expiresAt =
    draft.lifetime === null ? null : new Date(now.getTime() + draft.lifetime * 86_400_000).toISOString();
  return {
    name: trimSpace(draft.name),
    scopes: SCOPES.filter((scope) => draft.scopes.includes(scope)),
    expiresAt,
  };
}

export function toggleScope(scopes: readonly Scope[], scope: Scope): Scope[] {
  return scopes.includes(scope) ? scopes.filter((other) => other !== scope) : [...scopes, scope];
}

// Whether a token still counts by its expiry. Revoked tokens are not listed at all.
export function tokenExpired(token: Pick<Schema<"BotToken">, "expiresAt">, now: Date): boolean {
  return token.expiresAt != null && new Date(token.expiresAt).getTime() <= now.getTime();
}
