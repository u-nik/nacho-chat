import type { Page } from "@playwright/test";
import {
  apiError,
  cancelAlert,
  confirmAlert,
  countReads,
  createInvitationLink,
  createSpace,
  expectInSpace,
  inviteByEmail,
  memberRow,
  openProfile,
  openView,
  railItem,
  signUp,
} from "./support/app.ts";
import { messageAt, openConversation, sendMessage, spaceWithTwo } from "./support/chat.ts";
import { expectImageLoaded, pngFile, textFile } from "./support/files.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

// Where a picture goes: the avatar of the account and the icon of a Space.
const PICTURE_PATH = /^\/api\/v1\/(account\/avatar|spaces\/[^/]+\/icon)$/;
// Where members get the icon of their Space, and where whoever is only invited gets it: behind the link of the
// invitation, or for an invitation to their own address.
const SPACE_ICON_PATH = /^\/api\/v1\/spaces\/[^/]+\/icon$/;
const INVITATION_ICON_PATH = /^\/api\/v1\/(account\/)?invitations\/[^/]+\/icon$/;

/** Counts how often the page sends a picture to the server. */
function countUploads(page: Page): () => number {
  let uploads = 0;
  page.on("request", (request) => {
    if (request.method() === "PUT" && PICTURE_PATH.test(new URL(request.url()).pathname)) {
      uploads += 1;
    }
  });
  return () => uploads;
}

test("a picture in the profile shows next to one's own name, for others without reloading, and can be removed", async ({
  page,
  newSession,
}) => {
  const { anna, space, bensPage, main } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Hallo Ben");
  await expect(messageAt(bensPage, 1).getByTestId("avatar")).not.toHaveAttribute("data-picture");

  await openProfile(page);
  const field = page.getByTestId("profile-picture");
  await expect(field).not.toHaveAttribute("data-picture");
  // Whatever does not show a person with a picture is not reloaded for it: neither the account, which the response
  // already brings, nor the Spaces.
  const unrelated = countReads(page, /^\/api\/v1\/(account|spaces)$/);
  // A landscape image: the browser cuts a square out of the middle.
  await page.getByTestId("profile-picture-input").setInputFiles(pngFile("anna.png", 640, 360));
  await expect(page.getByTestId("toast-picture-saved")).toBeVisible();
  await expect(field).toHaveAttribute("data-picture", "");
  await expectImageLoaded(field.getByTestId("avatar"));
  // Also at the account menu of the Space rail.
  await expectImageLoaded(page.getByTestId("account-menu").getByTestId("avatar"));
  expect(unrelated()).toBe(0);

  // In the history it shows at one's own message immediately.
  await railItem(page, space.slug).click();
  await openConversation(page, main.name);
  await expectImageLoaded(messageAt(page, 1).getByTestId("avatar"));

  // Ben sees it without reloading: at the message already on his screen, and among the members.
  await expectImageLoaded(messageAt(bensPage, 1).getByTestId("avatar"));
  await openView(bensPage, "members");
  await expectImageLoaded(memberRow(bensPage, anna).getByTestId("avatar"));

  // Removal happens only after a confirmation prompt; "Cancel" leaves the picture in place.
  await openProfile(page);
  await page.getByTestId("profile-picture-remove").click();
  await cancelAlert(page);
  await expect(page.getByTestId("profile-picture-remove")).toBeFocused();
  await expect(field).toHaveAttribute("data-picture", "");
  await expect(page.getByTestId("toast-picture-removed")).toHaveCount(0);
  await page.getByTestId("profile-picture-remove").click();
  await confirmAlert(page);
  await expect(page.getByTestId("toast-picture-removed")).toBeVisible();
  await expect(field).not.toHaveAttribute("data-picture");
  await expect(page.getByTestId("profile-picture-remove")).toHaveCount(0);
  // The button the dialog returned focus to went with the picture: focus is now on choosing a new one.
  await expect(page.getByTestId("profile-picture-choose")).toBeFocused();

  // Ben's list of members loses it just as well, without reloading.
  await expect(memberRow(bensPage, anna).getByTestId("avatar")).not.toHaveAttribute("data-picture");
});

test("all members see a picture as the Space icon immediately; an open settings form stays valid", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const bensIcon = railItem(bensPage, space.slug).getByTestId("space-icon");
  await expect(bensIcon).not.toHaveAttribute("data-picture");

  await openView(page, "settings");
  // An input that is not saved yet.
  const renamed = `${space.name} neu`;
  await page.getByTestId("settings-name").fill(renamed);
  await expect(page.getByTestId("settings-unsaved")).toBeVisible();

  await page.getByTestId("settings-picture-input").setInputFiles(pngFile("icon.png", 300, 300));
  await expect(page.getByTestId("toast-picture-saved")).toBeVisible();
  await expect(page.getByTestId("settings-picture")).toHaveAttribute("data-picture", "");
  await expectImageLoaded(railItem(page, space.slug).getByTestId("space-icon"));
  await expectImageLoaded(bensIcon);

  // The picture does not change the version the inputs are based on: saving works without a conflict.
  await expect(page.getByTestId("settings-name")).toHaveValue(renamed);
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await expect(page.getByTestId("conflict-notice")).toHaveCount(0);
  await expect(bensPage.getByTestId("space-name")).toHaveText(renamed);

  // The icon disappears for everyone: the confirmation prompt says so beforehand.
  await page.getByTestId("settings-picture-remove").click();
  await expect(page.getByTestId("alert-dialog")).toContainText("Alle Mitglieder");
  await confirmAlert(page);
  await expect(page.getByTestId("toast-picture-removed")).toBeVisible();
  await expect(page.getByTestId("settings-picture")).not.toHaveAttribute("data-picture");
  await expect(page.getByTestId("settings-picture-choose")).toBeFocused();
  await expect(bensIcon).not.toHaveAttribute("data-picture");
});

test("whoever is invited sees the picture of the Space, among the open invitations and behind the link", async ({
  page,
  newSession,
}) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  await openView(page, "settings");
  await page.getByTestId("settings-picture-input").setInputFiles(pngFile("icon.png", 300, 300));
  await expect(page.getByTestId("toast-picture-saved")).toBeVisible();
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await openView(page, "invitations");
  const link = await inviteByEmail(page, ben.email);

  // Among the invitations to his own address, which the Space rail offers.
  await bensPage.reload();
  const button = bensPage.getByTestId("account-invitations-button");
  await expect(button).toHaveAttribute("data-count", "1");
  await button.click();
  const offered = bensPage
    .getByTestId("account-invitations-dialog")
    .locator(`[data-testid="account-invitation"][data-space-name="${space.name}"]`);
  await expectImageLoaded(offered.getByTestId("space-icon"));

  // Behind the link from the email. Ben is not a member yet: the Space's own address would refuse him.
  const fromSpace = countReads(bensPage, SPACE_ICON_PATH);
  await bensPage.goto(link);
  const invitation = bensPage.getByTestId("invitation");
  await expect(invitation.getByTestId("invitation-accept")).toBeVisible();
  await expectImageLoaded(invitation.getByTestId("space-icon"));
  expect(fromSpace()).toBe(0);

  // Once he has joined, the Space shows it to him as to every member.
  await invitation.getByTestId("invitation-accept").click();
  await expectInSpace(bensPage, space);
  await expectImageLoaded(railItem(bensPage, space.slug).getByTestId("space-icon"));
});

test("if the picture of the Space does not load, the invitation shows the initials and can still be accepted", async ({
  page,
  newSession,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  await page.getByTestId("settings-picture-input").setInputFiles(pngFile("icon.png", 300, 300));
  await expect(page.getByTestId("toast-picture-saved")).toBeVisible();
  await openView(page, "invitations");
  const link = await createInvitationLink(page);
  const bensPage = await newSession();
  await signUp(bensPage, newPerson());

  // What a pod of the previous release answers during an update: it does not know the address of the picture.
  guard.allowStatus(404, INVITATION_ICON_PATH);
  const asked = countReads(bensPage, INVITATION_ICON_PATH);
  await bensPage.route(
    (url) => INVITATION_ICON_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(404, "not_found")),
  );
  await bensPage.goto(link);
  const invitation = bensPage.getByTestId("invitation");
  await expect(invitation.getByTestId("invitation-accept")).toBeVisible();
  // The page did ask for the picture: only then does the missing one show the fallback and not a preview without one.
  await expect.poll(asked).toBeGreaterThan(0);
  const icon = invitation.getByTestId("space-icon");
  await expect(icon).not.toHaveAttribute("data-picture");
  await expect(icon).toHaveText(/\S/);

  await invitation.getByTestId("invitation-accept").click();
  await expectInSpace(bensPage, space);
});

test("the field reports a file that is not an image without sending it", async ({ page }) => {
  await signUp(page, newPerson());
  await openProfile(page);
  const uploads = countUploads(page);

  await page.getByTestId("profile-picture-input").setInputFiles(textFile("notiz.txt", "kein Bild"));
  await expect(page.getByTestId("profile-picture-error")).toHaveAttribute("data-code", "unreadable");
  expect(uploads()).toBe(0);

  // A picture afterwards works, and the message disappears.
  await page.getByTestId("profile-picture-input").setInputFiles(pngFile("ich.png", 64, 64));
  await expect(page.getByTestId("toast-picture-saved")).toBeVisible();
  await expect(page.getByTestId("profile-picture-error")).toHaveCount(0);
  expect(uploads()).toBe(1);
});
