import type { Locator, Page } from "@playwright/test";
import {
  addMember,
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
  ownMemberRow,
  railItem,
  signUp,
} from "./support/app.ts";
import { history, messageAt, openConversation, sendMessage, spaceWithTwo } from "./support/chat.ts";
import { expectImageLoaded, pngFile, textFile } from "./support/files.ts";
import { expect, test } from "./support/fixtures.ts";
import { openThread, thread, threadInput } from "./support/interaction.ts";
import { newPerson } from "./support/sign-in.ts";

// Where a picture goes: the avatar of the account, the picture of a member in a Space and the icon of a Space.
const PICTURE_PATH = /^\/api\/v1\/(account\/avatar|spaces\/[^/]+\/(icon|members\/[^/]+\/avatar))$/;
// Where members get the icon of their Space, and where whoever is only invited gets it: behind the link of the
// invitation, or for an invitation to their own address.
const SPACE_ICON_PATH = /^\/api\/v1\/spaces\/[^/]+\/icon$/;
const INVITATION_ICON_PATH = /^\/api\/v1\/(account\/)?invitations\/[^/]+\/icon$/;

// The picture of a member in a Space.
const MEMBER_PICTURE_PATH = /^\/api\/v1\/spaces\/[^/]+\/members\/[^/]+\/avatar$/;
// Where a new message and a new reply are sent.
const SEND_PATH = /^\/api\/v1\/spaces\/[^/]+\/conversations\/[^/]+\/messages(\/[^/]+\/replies)?$/;

// One of the six tones initials take without a picture (DESIGN.md).
const TONE = /^[1-6]$/;

// Two pictures smaller than the side the server cuts them to: their width tells them apart in the browser.
const PROFILE_SIDE = 64;
const SPACE_SIDE = 128;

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

/** The width of the picture an avatar shows once the browser has loaded it; 0 as long as it shows none. */
function shownWidth(avatar: Locator): Promise<number> {
  return avatar.evaluate((element) => {
    const image = element.querySelector("img");
    return image?.complete ? image.naturalWidth : 0;
  });
}

/** Chooses a picture of one's own in the Space the page is in, through the dialog at one's own row of members. */
async function choosePictureInSpace(page: Page, side: number): Promise<void> {
  await openView(page, "members");
  await ownMemberRow(page).getByTestId("member-menu").click();
  await page.getByTestId("member-rename").click();
  await page.getByTestId("member-picture-input").setInputFiles(pngFile("hier.png", side, side));
  await expect(page.getByTestId("toast-picture-saved")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("display-name-dialog")).toBeHidden();
}

test("a picture in the profile shows next to one's own name, for others without reloading, and can be removed", async ({
  page,
  newSession,
}) => {
  const { anna, space, bensPage, main } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Hallo Ben");
  await expect(messageAt(bensPage, 1).getByTestId("avatar")).not.toHaveAttribute("data-picture");
  await expect(messageAt(bensPage, 1).getByTestId("avatar")).toHaveAttribute("data-tone", TONE);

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

  // Ben sees it without reloading: at the message already on his screen, and among the members. The picture takes
  // the place of the tone.
  await expectImageLoaded(messageAt(bensPage, 1).getByTestId("avatar"));
  await expect(messageAt(bensPage, 1).getByTestId("avatar")).not.toHaveAttribute("data-tone");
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

  // Ben's list of members loses it just as well, without reloading, and the initials have their tone again.
  await expect(memberRow(bensPage, anna).getByTestId("avatar")).not.toHaveAttribute("data-picture");
  await expect(memberRow(bensPage, anna).getByTestId("avatar")).toHaveAttribute("data-tone", TONE);
});

test("without a picture, a member and a Space have the same tone wherever they show, for everyone", async ({
  page,
  newSession,
}) => {
  const { anna, space, bensPage } = await spaceWithTwo(page, newSession);
  await sendMessage(page, "Hallo Ben");

  // The tone comes from the member's ID: the same in Anna's history and in Ben's, and in both lists of members.
  const tone = await messageAt(page, 1).getByTestId("avatar").getAttribute("data-tone");
  expect(tone).toMatch(TONE);
  const annasTone = String(tone);
  await expect(messageAt(bensPage, 1).getByTestId("avatar")).toHaveAttribute("data-tone", annasTone);
  await openView(page, "members");
  await expect(ownMemberRow(page).getByTestId("avatar")).toHaveAttribute("data-tone", annasTone);
  await openView(bensPage, "members");
  await expect(memberRow(bensPage, anna).getByTestId("avatar")).toHaveAttribute("data-tone", annasTone);

  // The icon of the Space takes the Space's ID: the same color in both Space rails.
  const icon = await railItem(page, space.slug).getByTestId("space-icon").getAttribute("data-tone");
  expect(icon).toMatch(TONE);
  await expect(railItem(bensPage, space.slug).getByTestId("space-icon")).toHaveAttribute("data-tone", String(icon));
});

test("all members see a picture as the Space icon immediately; an open settings form stays valid", async ({
  page,
  newSession,
}) => {
  const { space, bensPage } = await spaceWithTwo(page, newSession);
  const bensIcon = railItem(bensPage, space.slug).getByTestId("space-icon");
  await expect(bensIcon).not.toHaveAttribute("data-picture");
  await expect(bensIcon).toHaveAttribute("data-tone", TONE);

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
  await expect(bensIcon).not.toHaveAttribute("data-tone");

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
  await expect(bensIcon).toHaveAttribute("data-tone", TONE);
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

test("a picture of one's own in a Space shows only there, for others without reloading, and can be removed", async ({
  page,
  newSession,
}) => {
  const { anna, space, bensPage } = await spaceWithTwo(page, newSession);
  // A second Space of both, in which Anna keeps the picture from her profile.
  const other = await createSpace(page);
  await addMember(page, bensPage, other);
  await openProfile(page);
  await page.getByTestId("profile-picture-input").setInputFiles(pngFile("anna.png", PROFILE_SIDE, PROFILE_SIDE));
  await expect(page.getByTestId("toast-picture-saved")).toBeVisible();

  // Ben looks at the members of the first Space; there Anna shows the picture from her profile for now.
  const annaForBen = memberRow(bensPage, anna).getByTestId("avatar");
  // The Space menu belongs to the sidebar of a Space: it opens once the switch is done, or the switch takes it away.
  await railItem(bensPage, space.slug).click();
  await expectInSpace(bensPage, space);
  await openView(bensPage, "members");
  await expect.poll(() => shownWidth(annaForBen)).toBe(PROFILE_SIDE);

  await railItem(page, space.slug).click();
  await expectInSpace(page, space);
  await openView(page, "members");
  const own = ownMemberRow(page);
  await own.getByTestId("member-menu").click();
  await page.getByTestId("member-rename").click();
  const field = page.getByTestId("member-picture");
  // Without one of its own, the preview shows the picture from the profile, and there is nothing to remove.
  await expect.poll(() => shownWidth(field.getByTestId("avatar"))).toBe(PROFILE_SIDE);
  await expect(field).not.toHaveAttribute("data-picture");
  await expect(page.getByTestId("member-picture-remove")).toHaveCount(0);

  await page.getByTestId("member-picture-input").setInputFiles(pngFile("anna-hier.png", SPACE_SIDE, SPACE_SIDE));
  // The toast of the picture in the profile may still be shown.
  await expect(page.getByTestId("toast-picture-saved").last()).toBeVisible();
  await expect(field).toHaveAttribute("data-picture", "");
  await expect.poll(() => shownWidth(field.getByTestId("avatar"))).toBe(SPACE_SIDE);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("display-name-dialog")).toBeHidden();
  await expect.poll(() => shownWidth(own.getByTestId("avatar"))).toBe(SPACE_SIDE);
  // The profile keeps its picture.
  await expect.poll(() => shownWidth(page.getByTestId("account-menu").getByTestId("avatar"))).toBe(PROFILE_SIDE);

  // Ben sees the new picture without reloading, but only in this Space: in the other one the profile's applies.
  await expect.poll(() => shownWidth(annaForBen)).toBe(SPACE_SIDE);
  await railItem(bensPage, other.slug).click();
  await expectInSpace(bensPage, other);
  await openView(bensPage, "members");
  await expect.poll(() => shownWidth(annaForBen)).toBe(PROFILE_SIDE);
  await railItem(bensPage, space.slug).click();
  await expectInSpace(bensPage, space);
  await openView(bensPage, "members");
  await expect.poll(() => shownWidth(annaForBen)).toBe(SPACE_SIDE);

  // Removal happens only after a confirmation prompt, which says what shows instead.
  await own.getByTestId("member-menu").click();
  await page.getByTestId("member-rename").click();
  await page.getByTestId("member-picture-remove").click();
  await expect(page.getByTestId("alert-dialog")).toContainText("Profilbild");
  await confirmAlert(page);
  await expect(page.getByTestId("toast-picture-removed")).toBeVisible();
  await expect(field).not.toHaveAttribute("data-picture");
  await expect(page.getByTestId("member-picture-remove")).toHaveCount(0);
  await expect(page.getByTestId("member-picture-choose")).toBeFocused();
  await expect.poll(() => shownWidth(field.getByTestId("avatar"))).toBe(PROFILE_SIDE);
  await expect.poll(() => shownWidth(annaForBen)).toBe(PROFILE_SIDE);
});

test("while the picture in a Space is saving, the dialog waits for it, and a failure shows there", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "members");
  await ownMemberRow(page).getByTestId("member-menu").click();
  await page.getByTestId("member-rename").click();
  // Whoever opens the dialog can type the display name right away; the picture above it comes second.
  await expect(page.getByTestId("display-name-input")).toBeFocused();
  await page.getByTestId("display-name-input").fill("Im Space");

  // The server refuses the picture, but its answer arrives only when the test lets it.
  guard.allowStatus(429, MEMBER_PICTURE_PATH);
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(
    (url) => MEMBER_PICTURE_PATH.test(url.pathname),
    async (route) => {
      await answered;
      await route.fulfill(apiError(429, "rate_limited"));
    },
  );
  const field = page.getByTestId("member-picture");
  await page.getByTestId("member-picture-input").setInputFiles(pngFile("hier.png", 64, 64));
  await expect(field).toHaveAttribute("aria-busy", "true");

  // Neither closing nor saving the name takes away the place where the outcome shows.
  await expect(page.getByTestId("display-name-submit")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("display-name-dialog")).toBeVisible();
  await expect(page.getByTestId("alert-dialog")).toHaveCount(0);
  answer();
  await expect(page.getByTestId("member-picture-error")).toHaveAttribute("data-code", "rate_limited");
  await expect(field).toHaveAttribute("aria-busy", "false");

  // The input is still there, and saving it works now.
  await expect(page.getByTestId("display-name-input")).toHaveValue("Im Space");
  await page.getByTestId("display-name-submit").click();
  await expect(page.getByTestId("toast-display-name-saved")).toBeVisible();
  await expect(page.getByTestId("display-name-dialog")).toBeHidden();
});

test("messages show the picture in the Space, also one the server has not confirmed", async ({
  page,
  newSession,
  guard,
}) => {
  const { main, bensPage } = await spaceWithTwo(page, newSession);
  await choosePictureInSpace(page, SPACE_SIDE);
  await openConversation(page, main.name);
  await sendMessage(page, "Hallo Ben");
  await expect.poll(() => shownWidth(messageAt(page, 1).getByTestId("avatar"))).toBe(SPACE_SIDE);
  await expect.poll(() => shownWidth(messageAt(bensPage, 1).getByTestId("avatar"))).toBe(SPACE_SIDE);
  // Ben answers, so that Anna's next message starts a group of its own and shows her picture.
  await sendMessage(bensPage, "Hallo Anna");
  await expect(messageAt(page, 2)).toBeVisible();

  // The next message does not get out: it stays with the picture in the Space, not the initials of the account.
  guard.allowConsole(/net::ERR_FAILED/);
  await page.route(
    (url) => SEND_PATH.test(url.pathname),
    async (route) => {
      if (route.request().method() !== "POST") {
        await route.fallback();
        return;
      }
      await route.abort("failed");
    },
  );
  await page.getByTestId("composer-input").fill("Kommt nicht an");
  await page.getByTestId("composer-input").press("Enter");
  const outgoing = history(page).getByTestId("outgoing-message");
  await expect(outgoing).toHaveAttribute("data-status", "failed");
  await expect.poll(() => shownWidth(outgoing.getByTestId("avatar"))).toBe(SPACE_SIDE);

  // So does the first reply in the thread of her own message, which has no reply of hers yet.
  await openThread(page, messageAt(page, 1));
  await threadInput(page).fill("Antwort kommt nicht an");
  await threadInput(page).press("Enter");
  const reply = thread(page).getByTestId("outgoing-message");
  await expect(reply).toHaveAttribute("data-status", "failed");
  await expect.poll(() => shownWidth(reply.getByTestId("avatar"))).toBe(SPACE_SIDE);
});
