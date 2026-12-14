import { LIMITS } from "../constants/limits.ts";
import type { Schema } from "../types/schema.ts";
import { botNameProblem } from "./bots.ts";
import { lengthOf, trimSpace } from "./text.ts";

// Custom slash commands of a Space (specification 3.10). The checks mirror the server's and are never stricter: whether
// a name belongs to a built-in command and whether the installation may call an address only the server says.

type CustomCommand = Schema<"CustomCommand">;

// A type, not an interface: the record form needs its index signature.
export type CommandDraft = {
  name: string;
  usageHint: string;
  description: string;
  url: string;
  mentions: boolean;
  // An existing bot, or NEW_BOT for one created with the command; only when creating.
  botId: string;
  // The name of a new bot.
  botName: string;
};

export const NEW_BOT = "";

// What the form of a command starts from. The bot of an existing one stays as it is: the form leaves those fields alone.
export function commandDraft(
  command: Pick<CustomCommand, "name" | "usageHint" | "description" | "url" | "mentions">,
): CommandDraft {
  return {
    name: command.name,
    usageHint: command.usageHint,
    description: command.description,
    url: command.url,
    mentions: command.mentions,
    botId: NEW_BOT,
    botName: "",
  };
}

const NAME = /^[a-z0-9][a-z0-9_-]*$/;

// The server takes the name in any case and stores it in lower case. A leading slash is no part of it.
export function commandNameProblem(name: string): "required" | "too_long" | "invalid" | null {
  if (name === "") {
    return "required";
  }
  if (lengthOf(name) > LIMITS.customCommandNameLength) {
    return "too_long";
  }
  return NAME.test(name.toLowerCase()) ? null : "invalid";
}

export function commandUsageProblem(usageHint: string): "too_long" | null {
  return lengthOf(usageHint) > LIMITS.customCommandUsageLength ? "too_long" : null;
}

export function commandDescriptionProblem(description: string): "too_long" | null {
  return lengthOf(description) > LIMITS.customCommandDescriptionLength ? "too_long" : null;
}

// An absolute http or https address without credentials or fragment.
export function commandUrlProblem(url: string): "required" | "too_long" | "invalid" | null {
  return integrationAddressProblem(url, LIMITS.customCommandUrlLength);
}

// The address of a system of the Space that the server calls, a command's or an event subscription's (3.10, 3.25):
// absolute, http or https, without credentials or fragment, at most maxLength characters.
export function integrationAddressProblem(url: string, maxLength: number): "required" | "too_long" | "invalid" | null {
  if (url === "") {
    return "required";
  }
  if (lengthOf(url) > maxLength) {
    return "too_long";
  }
  // As the server reads it: "https:host" and a backslash in the host are no address there, though the browser makes
  // one of them.
  const host = /^https?:\/\/([^/?#]*)/i.exec(url)?.[1];
  if (host === undefined || host.includes("\\")) {
    return "invalid";
  }
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    return "invalid";
  }
  const scheme = address.protocol === "http:" || address.protocol === "https:";
  const credentials = address.username !== "" || address.password !== "";
  // An empty fragment ("…/#") is none, for the server as here.
  return scheme && address.hostname !== "" && !credentials && address.hash === "" ? null : "invalid";
}

export function commandBotProblem(draft: Pick<CommandDraft, "botId" | "botName">): "required" | "too_long" | null {
  return draft.botId === NEW_BOT ? botNameProblem(trimSpace(draft.botName)) : null;
}

// The name as the person may type it: with a slash in front, as in the composer.
function plainName(name: string): string {
  return trimSpace(name).replace(/^\//, "");
}

export function commandBody(draft: CommandDraft): Schema<"CustomCommandCreate"> {
  const bot = draft.botId === NEW_BOT ? { bot: { name: trimSpace(draft.botName) } } : { botId: draft.botId };
  return {
    ...bot,
    name: plainName(draft.name),
    usageHint: trimSpace(draft.usageHint),
    description: trimSpace(draft.description),
    url: trimSpace(draft.url),
    mentions: draft.mentions,
  };
}

// Only what the person changed goes to the server: this keeps what others saved in the other fields meanwhile.
export function commandUpdate(changes: Partial<CommandDraft>): Schema<"CustomCommandUpdate"> {
  return {
    ...(changes.name === undefined ? {} : { name: plainName(changes.name) }),
    ...(changes.usageHint === undefined ? {} : { usageHint: trimSpace(changes.usageHint) }),
    ...(changes.description === undefined ? {} : { description: trimSpace(changes.description) }),
    ...(changes.url === undefined ? {} : { url: trimSpace(changes.url) }),
    ...(changes.mentions === undefined ? {} : { mentions: changes.mentions }),
  };
}

// How the input shows the command, as the server would: the name with its slash and the hint.
export function commandUsage(name: string, usageHint: string): string {
  const shown = `/${plainName(name).toLowerCase()}`;
  const hint = trimSpace(usageHint);
  return hint === "" ? shown : `${shown} ${hint}`;
}

export type CommandPause = NonNullable<CustomCommand["disabledReason"]>;

// Why a command is neither offered nor run, null while it runs. A reason this client does not know yet counts as the
// command not running.
export function commandPause(command: Pick<CustomCommand, "disabledReason">): CommandPause | "unknown" | null {
  const reason = command.disabledReason ?? null;
  if (reason === null) {
    return null;
  }
  return reason === "builtin_name" || reason === "bot_removed" || reason === "integrations_off" ? reason : "unknown";
}
