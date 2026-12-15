import type { Locator, Page } from "@playwright/test";
import { call } from "./chat.ts";

/** A group as the API returns it, as far as the tests need it. */
export interface Group {
  id: string;
  spaceId: string;
  handle: string;
  name: string;
}

/** Creates a group of the space as the person of the page; it starts without members. */
export async function createGroup(page: Page, spaceId: string, handle: string, name: string): Promise<Group> {
  const group = await call<Group>(page, "POST", `/api/v1/spaces/${spaceId}/groups`, { handle, name });
  return { ...group, spaceId };
}

/** Adds a member of the space to a group as the person of the page. */
export async function addToGroup(page: Page, group: Group, memberId: string): Promise<void> {
  await call(page, "PUT", `/api/v1/spaces/${group.spaceId}/groups/${group.id}/members/${memberId}`);
}

/** Takes a member out of a group as the person of the page. */
export async function removeFromGroup(page: Page, group: Group, memberId: string): Promise<void> {
  await call(page, "DELETE", `/api/v1/spaces/${group.spaceId}/groups/${group.id}/members/${memberId}`);
}

/** The messages that the person of the page was notified about and has not read yet, across their spaces. */
export async function notifiedMessages(page: Page): Promise<string[]> {
  const list = await call<{ items: { messageId: string }[] }>(page, "GET", "/api/v1/notifications?limit=100");
  return list.items.map((item) => item.messageId);
}

/** The row of a group on the "Groups" page, found by its handle. */
export function groupRow(page: Page, handle: string): Locator {
  return page.locator(`[data-testid="group-row"][data-handle=${JSON.stringify(handle)}]`);
}

/** The checkbox of a group in "Add" of a channel, found by its handle. */
export function groupOption(page: Page, handle: string): Locator {
  return page.locator(`[data-testid="group-option"][data-handle=${JSON.stringify(handle)}]`);
}
