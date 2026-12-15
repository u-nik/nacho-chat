import { confirmAlert, createSpace, openSpaceMenu, signUp } from "./support/app.ts";
import {
  conversationLink,
  createChannel,
  expectConversation,
  messageAt,
  openChannelSettings,
  openConversation,
  sendMessage,
} from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

// Shared channels between Spaces (docs/specification.md 3.27): each Space keeps a channel of its own, and what is said
// in one arrives in the other, with the people of the other Space marked with the name of their Space.

test("two spaces share a channel: each writes in its own, sees the other's people by their space, and either ends it", async ({
  page,
  newSession,
}) => {
  test.slow();
  const anna = newPerson();
  const ben = newPerson();

  // Anna shares "launch" of her Space from the settings of the channel and gets a link for one use.
  await signUp(page, anna);
  const acme = await createSpace(page);
  await createChannel(page, acme, "launch");
  await openConversation(page, "launch");
  await openChannelSettings(page);
  const sharing = page.getByTestId("channel-sharing");
  await expect(sharing).toHaveAttribute("data-state", "invite");
  await sharing.getByTestId("channel-sharing-create").click();
  const link = await sharing.getByTestId("created-link-url").inputValue();
  expect(link).toMatch(/\/channel-invitations\/[A-Za-z0-9_-]{43}$/);
  await sharing.getByTestId("created-link-done").click();
  await expect(sharing.getByTestId("channel-invitation-row")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("channel-settings-dialog")).toBeHidden();

  // Ben owns a Space of his own and accepts the link for it, under a name of his choosing.
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  const globex = await createSpace(bensPage);
  await bensPage.goto(link);
  const invitation = bensPage.getByTestId("channel-invitation");
  await expect(invitation.getByTestId("channel-invitation-text")).toHaveAttribute("data-channel", "launch");
  await expect(invitation.getByTestId("channel-invitation-text")).toHaveAttribute("data-space", acme.name);
  await expect(invitation.getByTestId("channel-invitation-name")).toHaveValue("launch");
  await invitation.getByTestId("channel-invitation-name").fill("with-acme");
  await invitation.getByTestId("channel-invitation-accept").click();
  await expect(bensPage.getByTestId("toast-shared-channel-accepted")).toBeVisible();
  await expectConversation(bensPage, "with-acme");
  await expect(bensPage.getByTestId("conversation-shared")).toHaveAttribute("data-space", acme.name);
  await expect(conversationLink(bensPage, "with-acme")).toHaveAttribute("data-shared", /.*/);

  // Anna's channel learns that it is shared, without reloading.
  await expect(page.getByTestId("conversation-shared")).toHaveAttribute("data-space", globex.name);

  // What Anna says arrives in Ben's channel, by Anna of the other Space, and the other way round.
  await sendMessage(page, "Hello Globex");
  const arrived = messageAt(bensPage, 1);
  await expect(arrived).toContainText("Hello Globex");
  await expect(arrived.getByTestId("external-mark")).toHaveAttribute("data-space", acme.name);
  await sendMessage(bensPage, "Hello Acme");
  const answered = messageAt(page, 2);
  await expect(answered).toContainText("Hello Acme");
  await expect(answered.getByTestId("external-mark")).toHaveAttribute("data-space", globex.name);

  // Anna ends the sharing on the page of her Space's shared channels. Both keep what was said.
  await openSpaceMenu(page);
  await page.getByTestId("nav-shared-channels").click();
  const row = page.locator('[data-testid="shared-channel-row"][data-name="launch"]');
  await expect(row).toHaveAttribute("data-space", globex.name);
  await row.getByTestId("shared-channel-end").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-channel-unshared")).toBeVisible();
  await expect(page.getByTestId("shared-channels-empty")).toBeVisible();
  await expect(bensPage.getByTestId("conversation-shared")).toHaveCount(0);
  await expect(messageAt(bensPage, 1)).toContainText("Hello Globex");
  await expect(messageAt(bensPage, 2)).toContainText("Hello Acme");
});
