import type { Locator, Page } from "@playwright/test";
import { type Conversation, call } from "./chat.ts";
import { expect } from "./fixtures.ts";

// The links below a conversation's header and the list of its files (docs/specification.md 3.33).

export interface ConversationLink {
  id: string;
  title: string;
}

/** Adds a link to a conversation through the API, after the others. */
export function addLink(page: Page, conversation: Conversation, title: string, emoji = ""): Promise<ConversationLink> {
  const path = `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/links`;
  return call(page, "POST", path, { title, url: `https://example.com/${encodeURIComponent(title)}`, emoji });
}

/** A link below the header, by its title. */
export function linkEntry(page: Page, title: string): Locator {
  return page.locator(`[data-testid="link-entry"][data-title=${JSON.stringify(title)}]`);
}

/** The titles of the links below the header, in their order. */
export async function expectLinks(page: Page, titles: string[]): Promise<void> {
  await expect
    .poll(() => page.getByTestId("link-entry").evaluateAll((entries) => entries.map((entry) => entry.dataset.title)))
    .toEqual(titles);
}

/** A file in the open column, by its name. */
export function fileRow(page: Page, name: string): Locator {
  return page.locator(`[data-testid="file-row"][data-name=${JSON.stringify(name)}]`);
}

/** The names of the files in the open column, in their order. */
export async function expectFiles(page: Page, names: string[]): Promise<void> {
  await expect(page.getByTestId("file-browser")).toHaveAttribute("data-stale", "false");
  await expect
    .poll(() => page.getByTestId("file-row").evaluateAll((rows) => rows.map((row) => row.dataset.name)))
    .toEqual(names);
}
