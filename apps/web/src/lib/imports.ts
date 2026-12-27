import { LIMITS } from "../constants/limits.ts";
import type { components } from "./api/schema";
import { channelNameProblem } from "./channels.ts";
import { trimSpace } from "./text.ts";

type Schemas = components["schemas"];
type SpaceImport = Schemas["SpaceImport"];
type ImportChannel = Schemas["ImportChannel"];
type ImportChannelChoice = Schemas["ImportChannelChoice"];

// Importing a Slack workspace (docs/specification.md 3.34): what the page derives from the state the server names.

const ENDED: readonly SpaceImport["status"][] = ["done", "cancelled", "failed"];

// Not ended: as long as there is one, the Space takes no other.
export function isImportOpen(status: SpaceImport["status"]): boolean {
  return !ENDED.includes(status);
}

// The server works on it: the page asks again until it is through.
export function isImportMoving(status: SpaceImport["status"]): boolean {
  return status === "checking" || status === "importing" || status === "cancelling";
}

export type ArchiveProblem = "not_zip" | "empty" | "too_large";

// What the server would reject about a chosen file, by its name and size alone; only the server looks inside.
export function archiveProblem(name: string, size: number): ArchiveProblem | null {
  if (!name.toLowerCase().endsWith(".zip")) {
    return "not_zip";
  }
  if (size < 1) {
    return "empty";
  }
  return size > LIMITS.importSize ? "too_large" : null;
}

// What an import leaves behind, in the order in which people miss it.
const LEFT_OUT = ["files", "workspaceEmoji", "privateConversations", "leftOut", "unreadable"] as const;

export type LeftOut = (typeof LEFT_OUT)[number];

export function leftOutOf(contents: Schemas["SpaceImportContents"]): { kind: LeftOut; count: number }[] {
  return LEFT_OUT.map((kind) => ({ kind, count: contents[kind] })).filter((entry) => entry.count > 0);
}

// What the owner changed about the channels as the server proposes them: all of them, under the names it found free.
export interface ImportDraft {
  skipped: ReadonlySet<string>;
  names: ReadonlyMap<string, string>;
}

export const UNTOUCHED: ImportDraft = { skipped: new Set(), names: new Map() };

export function importedName(channel: Pick<ImportChannel, "id" | "name">, draft: ImportDraft): string {
  return draft.names.get(channel.id) ?? channel.name;
}

// The channels to import and what each will be called, as the server takes them.
export function chosenChannels(
  channels: readonly Pick<ImportChannel, "id" | "name">[],
  draft: ImportDraft,
): ImportChannelChoice[] {
  return channels
    .filter((channel) => !draft.skipped.has(channel.id))
    .map((channel) => ({ id: channel.id, name: trimSpace(importedName(channel, draft)) }));
}

// Chooses channels or leaves them out: one, or all that the filter shows.
export function withChosen(draft: ImportDraft, ids: Iterable<string>, chosen: boolean): ImportDraft {
  const skipped = new Set(draft.skipped);
  for (const id of ids) {
    if (chosen) {
      skipped.delete(id);
    } else {
      skipped.add(id);
    }
  }
  return { ...draft, skipped };
}

// A name as typed; the one the server proposed is no change.
export function withName(draft: ImportDraft, channel: Pick<ImportChannel, "id" | "name">, name: string): ImportDraft {
  const names = new Map(draft.names);
  if (name === channel.name) {
    names.delete(channel.id);
  } else {
    names.set(channel.id, name);
  }
  return { ...draft, names };
}

export type ImportNameProblem = "required" | "too_long" | "invalid" | "taken";

// The names that cannot be, by channel: against the rules of a channel's name, or the same as an earlier one of the
// choice. Only the server knows which ones the Space has.
export function importNameProblems(choices: readonly ImportChannelChoice[]): Map<string, ImportNameProblem> {
  const problems = new Map<string, ImportNameProblem>();
  const seen = new Set<string>();
  for (const { id, name } of choices) {
    const problem = channelNameProblem(name) ?? (seen.has(name) ? "taken" : null);
    if (problem !== null) {
      problems.set(id, problem);
    }
    seen.add(name);
  }
  return problems;
}

const NAME_FIELD = /^channels\.(\d+)\.name$/;

// The names the server rejected of the choice it was sent, by channel. Its order is the one of the choice.
export function refusedNames(
  fields: readonly { field: string; code: string }[],
  sent: readonly ImportChannelChoice[],
): Map<string, ImportNameProblem> {
  const problems = new Map<string, ImportNameProblem>();
  for (const { field, code } of fields) {
    const choice = sent[Number(NAME_FIELD.exec(field)?.[1] ?? Number.NaN)];
    if (choice !== undefined) {
      problems.set(choice.id, code === "taken" || code === "too_long" || code === "required" ? code : "invalid");
    }
  }
  return problems;
}

// The channels whose name in the workspace or here contains the text, for a list of hundreds.
export function filterImportChannels<T extends Pick<ImportChannel, "id" | "name" | "sourceName">>(
  channels: readonly T[],
  text: string,
  draft: ImportDraft,
): T[] {
  const wanted = trimSpace(text).replace(/^#/, "").toLowerCase();
  if (wanted === "") {
    return [...channels];
  }
  return channels.filter(
    (channel) =>
      channel.sourceName.toLowerCase().includes(wanted) || importedName(channel, draft).toLowerCase().includes(wanted),
  );
}
