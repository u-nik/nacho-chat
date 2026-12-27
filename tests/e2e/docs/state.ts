import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { SpaceSeed } from "../support/app.ts";
import type { Conversation, Message } from "../support/chat.ts";
import type { Language, PersonKey } from "./content.ts";

// What the setup leaves for the pictures: the sessions of the people and the IDs of what they made. It lies with the
// other generated files of the local cluster, which Git ignores (dev/.local).
const FOLDER = fileURLToPath(new URL("../../../dev/.local/docs-screenshots/", import.meta.url));

export interface Demo {
  space: SpaceSeed;
  spaceId: string;
  partner: SpaceSeed;
  members: Record<PersonKey, string>;
  channels: Record<"main" | "website" | "design" | "support" | "social" | "leads" | "news", Conversation>;
  direct: Conversation;
  review: Message;
  moderatorRole: string;
  leaveWorkflow: string;
  standupWorkflow: string;
}

/** The file with the session of a person; it holds a sign-in to the local cluster. */
export function sessionFile(language: Language, person: PersonKey): string {
  mkdirSync(FOLDER, { recursive: true });
  return `${FOLDER}${language}-${person}.json`;
}

export function writeDemo(language: Language, demo: Demo): void {
  mkdirSync(FOLDER, { recursive: true });
  writeFileSync(`${FOLDER}${language}.json`, JSON.stringify(demo, null, 2));
}

export function readDemo(language: Language): Demo {
  return JSON.parse(readFileSync(`${FOLDER}${language}.json`, "utf8")) as Demo;
}
