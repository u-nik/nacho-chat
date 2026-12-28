import { expect, type Locator, type Page } from "@playwright/test";
import type { SpaceSeed } from "./app.ts";
import { type Conversation, call, ownMemberId } from "./chat.ts";

// The sidebar of one's own (docs/specification.md 3.24): channel groups, favorites and the sections around them.

const CONVERSATIONS_PATH = /^\/api\/v1\/(?:bootstrap|spaces\/[^/]+\/conversations(?:\/[^/]+)?)$/;

/** A channel group in the sidebar, by its name. */
export function channelGroup(page: Page, name: string): Locator {
  return page.locator(`[data-testid="channel-group"][data-name=${JSON.stringify(name)}]`);
}

/** The names of the conversations in a section or a group of the sidebar, in their order. */
export function namesIn(section: Locator): Locator {
  return section.getByTestId("conversation-link-name");
}

/** Puts channels into a new group of the person of the page, in this order, as another device would do. */
export async function groupInSidebar(
  page: Page,
  space: SpaceSeed,
  name: string,
  channels: Conversation[],
): Promise<void> {
  const spaceId = channels[0]?.spaceId;
  expect(spaceId, "a group starts with a channel").toBeDefined();
  const groups = `/api/v1/spaces/${spaceId}/members/${await ownMemberId(page, space)}/channel-groups`;
  const { id } = await call<{ id: string }>(page, "POST", groups, { name });
  for (const channel of channels) {
    await call(page, "PUT", `${groups}/${id}/channels/${channel.id}`, {});
  }
}

/** Marks a conversation as a favorite of the person of the page, as another device would do. */
export async function addFavorite(page: Page, conversation: Conversation): Promise<void> {
  await call(page, "PUT", `/api/v1/spaces/${conversation.spaceId}/conversations/${conversation.id}/favorite`);
}

/** From the next load on, conversations come as a pod of the previous release sends them: without the star. */
export async function loadWithoutFavorites(page: Page): Promise<void> {
  await page.route(
    (url) => CONVERSATIONS_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "GET") {
        return route.fallback();
      }
      const response = await route.fetch();
      const body = JSON.parse(await response.text(), (key, value) => (key === "favorite" ? undefined : value));
      return route.fulfill({ response, json: body });
    },
  );
}
