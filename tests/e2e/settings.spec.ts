import type { Page } from "@playwright/test";
import {
  addMember,
  allowRole,
  apiError,
  cancelAlert,
  chooseView,
  confirmAlert,
  createSpace,
  deleteSpace,
  errorToast,
  expectInSpace,
  holdReads,
  invitationRow,
  inviteByEmail,
  memberRow,
  muteEvents,
  openProfile,
  openView,
  railItem,
  roleOption,
  signUp,
  takeFromRole,
} from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/sign-in.ts";

// A single Space, the list of Spaces, the deletion, and a Space's invitations and channels.
const SPACE_PATH = /^\/api\/v1\/spaces\/[^/]+$/;
const SPACE_LIST_PATH = /^\/api\/v1\/spaces$/;
// The list of the person's own conversations in a Space.
const DELETION_PATH = /^\/api\/v1\/spaces\/[^/]+\/deletion$/;
const INVITATION_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/invitations$/;
const CHANNEL_LIST_PATH = /^\/api\/v1\/spaces\/[^/]+\/channels$/;

interface SpaceList {
  items: { slug: string; settings: Record<string, boolean> }[];
}

/** The Space's switches as the server keeps them, including those the form does not show yet. */
async function settingsAtServer(page: Page, slug: string): Promise<Record<string, boolean>> {
  const list = (await (await page.request.get("/api/v1/spaces")).json()) as SpaceList;
  const settings = list.items.find((space) => space.slug === slug)?.settings;
  expect(settings, `Space ${slug} in the API's list`).toBeDefined();
  return settings ?? {};
}

/** Counts how often the page tries to save something. */
function countSaves(page: Page): () => number {
  let saves = 0;
  page.on("request", (request) => {
    if (request.method() === "PATCH") {
      saves += 1;
    }
  });
  return () => saves;
}

/** The color to which the browser resolves one of the app's color tokens in the color scheme currently in effect. */
async function tokenColor(page: Page, token: string): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("div");
    probe.style.color = `var(--${name})`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);
}

test("saving a Space's settings", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  const before = await settingsAtServer(page, space.slug);

  await expect(page.getByTestId("setting-invitationLinksEnabled")).toHaveAttribute("aria-checked", "true");
  // Link previews are on in a new Space, where the installation offers them (dev/values.local.yaml).
  await expect(page.getByTestId("setting-linkPreviews")).toHaveAttribute("aria-checked", "true");

  const renamed = { ...space, name: `${space.name} neu` };
  await expect(page.getByTestId("settings-save")).toBeDisabled();
  await page.getByTestId("settings-name").fill(renamed.name);
  await page.getByTestId("settings-icon").fill("🚀");
  await page.getByTestId("setting-invitationLinksEnabled").click();
  await expect(page.getByTestId("settings-unsaved")).toBeVisible();
  const sent = page.waitForRequest((request) => request.method() === "PATCH");
  await page.getByTestId("settings-save").click();

  // Only what has changed is sent: the switch for link previews is left out, and what members may is on another page.
  expect((await sent).postDataJSON()).toEqual({
    name: renamed.name,
    icon: "🚀",
    settings: { invitationLinksEnabled: false },
  });
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await expect(page.getByTestId("settings-unsaved")).toHaveCount(0);
  // The new name also appears in the sidebar without a reload.
  await expectInSpace(page, renamed);

  await page.reload();
  await expect(page.getByTestId("settings-name")).toHaveValue(renamed.name);
  await expect(page.getByTestId("settings-icon")).toHaveValue("🚀");
  await expect(page.getByTestId("setting-invitationLinksEnabled")).toHaveAttribute("aria-checked", "false");
  // The Space's address is fixed.
  await expect(page.getByTestId("settings-slug")).toHaveValue(space.slug);
  // The save did not touch at the server what stayed unchanged.
  const after = await settingsAtServer(page, space.slug);
  expect(after).toEqual({ ...before, invitationLinksEnabled: false });
  expect(Object.keys(after)).toEqual(
    expect.arrayContaining(["membersMayInvite", "membersMayCreateChannels", "linkPreviews"]),
  );

  // The disabled invitation links take effect in the "Invitations" view.
  await openView(page, "invitations");
  await expect(page.getByTestId("invitation-links-disabled")).toBeVisible();
  await expect(page.getByTestId("invite-link-submit")).toHaveCount(0);
  await expect(page.getByTestId("invite-email")).toBeVisible();
});

test("once members may no longer create channels, the button disappears for them at once", async ({
  page,
  newSession,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, newPerson());
  await addMember(page, bensPage, space);

  // By default members may create channels. Ben already has the dialog open when that changes.
  await expect(bensPage.getByTestId("space-sidebar")).toHaveAttribute("data-role", "member");
  await bensPage.getByTestId("create-channel").click();
  await expect(bensPage.getByTestId("create-channel-dialog")).toBeVisible();
  await bensPage.getByTestId("channel-name-input").fill("zu-spaet");

  // What members may is on the page of their role and stored in the settings of the Space.
  const sent = page.waitForRequest((request) => request.method() === "PATCH");
  await takeFromRole(page, "member", "channels.create");
  expect((await sent).postDataJSON()).toEqual({ settings: { membersMayCreateChannels: false } });

  // For Ben the button is gone without a reload; he can still browse channels and start direct messages.
  await expect(bensPage.getByTestId("create-channel")).toHaveCount(0);
  await expect(bensPage.getByTestId("nav-channels")).toBeVisible();
  await expect(bensPage.getByTestId("new-direct")).toBeVisible();
  // The server refuses what he still submits; the dialog says so and stays usable.
  guard.allowStatus(403, CHANNEL_LIST_PATH);
  await bensPage.getByTestId("create-channel-submit").click();
  await expect(bensPage.getByTestId("create-channel-error")).toHaveAttribute("data-code", "forbidden");
  await expect(bensPage.getByTestId("create-channel-submit")).toBeEnabled();
  await bensPage.keyboard.press("Escape");
  await confirmAlert(bensPage);
  await expect(bensPage.getByTestId("create-channel-dialog")).toBeHidden();
  // Focus goes to what Tab reaches first in the sidebar's conversations instead of the button, not to the start of the
  // document: the heading of "Channels", which collapses the section.
  await expect(bensPage.getByTestId("channel-list-toggle")).toBeFocused();
  // The Owner can still create channels.
  await expect(page.getByTestId("create-channel")).toBeVisible();

  // With the permission, the button comes back.
  await allowRole(page, "member", "channels.create");
  await expect(bensPage.getByTestId("create-channel")).toBeVisible();
});

test("the saved name appears in the sidebar and title at once, even if the refetch hangs", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  const release = await holdReads(page, SPACE_LIST_PATH);

  const renamed = { ...space, name: `${space.name} neu` };
  await page.getByTestId("settings-name").fill(renamed.name);
  await page.getByTestId("setting-invitationLinksEnabled").click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await expectInSpace(page, renamed);
  await expect(page).toHaveTitle(`Einstellungen · ${renamed.name} · Nacho`);
  await expect(page.getByTestId("settings-unsaved")).toHaveCount(0);

  await release();
  await expectInSpace(page, renamed);
});

test("an empty name shows as an error at the field only after saving and is not saved", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  const saves = countSaves(page);

  await page.getByTestId("settings-name").fill("   ");
  await page.getByTestId("settings-icon").fill("ab");
  // The input has arrived; as long as nobody saves, the fields show no warning.
  await expect(page.getByTestId("settings-unsaved")).toBeVisible();
  await expect(page.getByTestId("settings-name-error")).toHaveCount(0);
  await expect(page.getByTestId("settings-icon-error")).toHaveCount(0);

  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("settings-name-error")).toHaveAttribute("data-code", "required");
  await expect(page.getByTestId("settings-icon-error")).toHaveAttribute("data-code", "invalid");
  // The errors are shown, so the click has been processed: nothing was sent, and nothing was reported either.
  expect(saves()).toBe(0);
  await expect(page.getByTestId("toast-settings-saved")).toHaveCount(0);
  await expect(page.getByTestId("space-name")).toHaveText(space.name);
  await expect(page.getByTestId("settings-unsaved")).toBeVisible();

  // The draft never reached the server. The reload asks for confirmation because the draft is still in the form.
  page.once("dialog", (dialog) => void dialog.accept());
  await page.reload();
  await expect(page.getByTestId("settings-name")).toHaveValue(space.name);
  await expect(page.getByTestId("settings-icon")).toHaveValue("");
  expect(saves()).toBe(0);
});

test("unsaved settings: switching the view asks for confirmation", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  const saves = countSaves(page);

  const draft = `${space.name} Entwurf`;
  await page.getByTestId("settings-name").fill(draft);
  await expect(page.getByTestId("settings-unsaved")).toBeVisible();

  // "Cancel" stays in the view; the input is still there.
  await chooseView(page, "members");
  await cancelAlert(page);
  await expect(page.getByTestId("settings")).toBeVisible();
  await expect(page.getByTestId("settings-name")).toHaveValue(draft);

  // Once confirmed, the switch goes ahead; nothing was saved.
  await chooseView(page, "members");
  await confirmAlert(page);
  await expect(page.getByTestId("members")).toBeVisible();
  await expect(page.getByTestId("space-name")).toHaveText(space.name);
  expect(saves()).toBe(0);
  await openView(page, "settings");
  await expect(page.getByTestId("settings-name")).toHaveValue(space.name);
});

test("two tabs: the second does not overwrite the first one's change", async ({ context, page, guard }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  // The second tab hears nothing of the first one's change; otherwise its form would follow at once.
  const secondTab = await context.newPage();
  await muteEvents(secondTab);
  await secondTab.goto(page.url());
  await expect(secondTab.getByTestId("space-settings-form")).toBeVisible();

  const renamed = { ...space, name: `${space.name} aus Tab 1` };
  await page.getByTestId("settings-name").fill(renamed.name);
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();

  // The second tab still knows the old version and changes a different field.
  guard.allowStatus(412, SPACE_PATH);
  await secondTab.getByTestId("settings-icon").fill("🛰️");
  await secondTab.getByTestId("setting-invitationLinksEnabled").click();
  await secondTab.getByTestId("settings-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await expect(secondTab.getByTestId("toast-settings-saved")).toHaveCount(0);
  // As long as the conflict is open, saving is not possible; the tab's own input is still there.
  await expect(secondTab.getByTestId("settings-save")).toBeDisabled();
  await expect(secondTab.getByTestId("settings-icon")).toHaveValue("🛰️");

  // "Apply my changes" applies them on top of the newer version: the name from tab 1 stays.
  await secondTab.getByTestId("conflict-keep").click();
  await expect(secondTab.getByTestId("conflict-notice")).toHaveCount(0);
  await expect(secondTab.getByTestId("settings-name")).toHaveValue(renamed.name);
  await expect(secondTab.getByTestId("settings-icon")).toHaveValue("🛰️");
  await secondTab.getByTestId("settings-save").click();
  await expect(secondTab.getByTestId("toast-settings-saved")).toBeVisible();

  await page.reload();
  await expect(page.getByTestId("settings-name")).toHaveValue(renamed.name);
  await expect(page.getByTestId("settings-icon")).toHaveValue("🛰️");
  await expect(page.getByTestId("setting-invitationLinksEnabled")).toHaveAttribute("aria-checked", "false");
});

test('two tabs: "Load the new version" discards the unsaved input', async ({ context, page, guard }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  // The second tab hears nothing of the first one's change; otherwise its form would follow at once.
  const secondTab = await context.newPage();
  await muteEvents(secondTab);
  await secondTab.goto(page.url());
  await expect(secondTab.getByTestId("space-settings-form")).toBeVisible();

  const renamed = `${space.name} aus Tab 1`;
  await page.getByTestId("settings-name").fill(renamed);
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();

  guard.allowStatus(412, SPACE_PATH);
  await secondTab.getByTestId("settings-name").fill(`${space.name} aus Tab 2`);
  await secondTab.getByTestId("settings-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await secondTab.getByTestId("conflict-discard").click();
  await expect(secondTab.getByTestId("settings-name")).toHaveValue(renamed);
  await expect(secondTab.getByTestId("settings-unsaved")).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId("settings-name")).toHaveValue(renamed);
});

test("the settings follow what somebody else saves, and show a conflict only over unsaved input", async ({
  context,
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  const secondTab = await context.newPage();
  await secondTab.goto(page.url());
  await expect(secondTab.getByTestId("space-settings-form")).toBeVisible();

  await page.getByTestId("settings-name").fill(`${space.name} neu`);
  await page.getByTestId("settings-save").click();
  await expect(secondTab.getByTestId("settings-name")).toHaveValue(`${space.name} neu`);
  await expect(secondTab.getByTestId("conflict-notice")).toHaveCount(0);

  await secondTab.getByTestId("settings-icon").fill("🛰️");
  await page.getByTestId("settings-name").fill(`${space.name} noch neuer`);
  await page.getByTestId("settings-save").click();
  await expect(secondTab.getByTestId("conflict-notice")).toBeVisible();
  await expect(secondTab.getByTestId("settings-icon")).toHaveValue("🛰️");
});

test("deleting and restoring a Space", async ({ page, newSession, guard }) => {
  guard.allowLosingAccess();
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);

  await openView(page, "settings");
  await page.getByTestId("delete-space").click();
  await expect(page.getByTestId("delete-space-dialog")).toBeVisible();
  // Only typing the Space's address enables the deletion.
  await expect(page.getByTestId("delete-space-submit")).toBeDisabled();
  await page.getByTestId("delete-space-confirmation").fill(`${space.slug}-x`);
  await expect(page.getByTestId("delete-space-submit")).toBeDisabled();
  await page.getByTestId("delete-space-confirmation").fill(space.slug);
  const answered = page.waitForResponse((response) => DELETION_PATH.test(new URL(response.url()).pathname));
  await page.getByTestId("delete-space-submit").click();
  // 201 if this call deleted it, 200 if the Space already was deleted: the page takes both as success.
  expect([200, 201]).toContain((await answered).status());

  // For the Owner the Space stays in the rail as deleted, with the deadline and the way back.
  await expect(page.getByTestId("deleted-space")).toBeVisible();
  await expect(page.getByTestId("toast-space-deleted")).toBeVisible();
  await expect(page.getByTestId("deleted-space-purge")).toHaveAttribute("data-purge-at", /^\d{4}-\d{2}-\d{2}T/);
  await expect(railItem(page, space.slug)).toHaveAttribute("data-deleted", "true");
  await expect(page.getByTestId("space-sidebar")).toHaveCount(0);
  await expect(page).toHaveTitle(`${space.name} ist gelöscht · Nacho`);
  await page.reload();
  await expect(page.getByTestId("deleted-space")).toBeVisible();

  // For a member it is gone.
  await bensPage.reload();
  await expect(bensPage.getByTestId("space-not-found")).toBeVisible();
  await expect(railItem(bensPage, space.slug)).toHaveCount(0);

  await page.getByTestId("restore-space").click();
  await expectInSpace(page, space);
  await expect(railItem(page, space.slug)).toHaveAttribute("data-deleted", "false");
  await expect(page.getByTestId("deleted-space")).toHaveCount(0);

  // Ben gets it back without reloading: his page shows the Space again where it just reported it gone.
  await expectInSpace(bensPage, space);
});

test("if the permission to delete has been lost in the meantime, the message stays even though the dialog disappears", async ({
  page,
  newSession,
  guard,
}) => {
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);
  await openView(page, "members");
  // Anna's page receives no events: she learns what Ben is about to do only from the response to her own attempt.
  await muteEvents(page);
  await page.reload();
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "owner").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();

  // Anna already has the dialog open when Ben demotes her to Admin.
  await openView(page, "settings");
  await page.getByTestId("delete-space").click();
  await page.getByTestId("delete-space-confirmation").fill(space.slug);
  await bensPage.reload();
  await openView(bensPage, "members");
  await memberRow(bensPage, anna).getByTestId("member-menu").click();
  await roleOption(bensPage, "admin").click();
  await expect(bensPage.getByTestId("toast-role-changed")).toBeVisible();

  guard.allowStatus(403, DELETION_PATH);
  await page.getByTestId("delete-space-submit").click();
  // The page refetches Anna's role: the danger zone and the dialog no longer exist for her. The toast says why.
  await expect(page.getByTestId("danger-zone")).toHaveCount(0);
  await expect(page.getByTestId("delete-space-dialog")).toHaveCount(0);
  await expect(errorToast(page, "forbidden")).toBeVisible();
  await expect(page.getByTestId("space-settings-form")).toBeVisible();
});

test("if the membership has been lost by the time of the deletion, the message stays even though the view disappears", async ({
  page,
  newSession,
  guard,
}) => {
  guard.allowLosingAccess();
  const anna = newPerson();
  const ben = newPerson();
  await signUp(page, anna);
  const space = await createSpace(page);
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  await addMember(page, bensPage, space);
  await openView(page, "members");
  // Anna's page receives no events: she learns what Ben is about to do only from the response to her own attempt.
  await muteEvents(page);
  await page.reload();
  await memberRow(page, ben).getByTestId("member-menu").click();
  await roleOption(page, "owner").click();
  await expect(page.getByTestId("toast-role-changed")).toBeVisible();

  // Anna already has the dialog open when Ben removes her from the Space.
  await openView(page, "settings");
  await page.getByTestId("delete-space").click();
  await page.getByTestId("delete-space-confirmation").fill(space.slug);
  await bensPage.reload();
  await openView(bensPage, "members");
  await memberRow(bensPage, anna).getByTestId("member-menu").click();
  await bensPage.getByTestId("member-remove").click();
  await confirmAlert(bensPage);
  await expect(bensPage.getByTestId("toast-member-removed")).toBeVisible();

  guard.allowStatus(404, DELETION_PATH);
  await page.getByTestId("delete-space-submit").click();
  // The page refetches Anna's Spaces: this one no longer exists for her. The toast says why the deletion failed.
  await expect(page.getByTestId("space-not-found")).toBeVisible();
  await expect(page.getByTestId("delete-space-dialog")).toHaveCount(0);
  await expect(errorToast(page, "not_found")).toBeVisible();
  // Nothing is deleted: Ben is still in the Space.
  await bensPage.reload();
  await expectInSpace(bensPage, space);
});

// At the bottom right the toast lay over "Delete space" and swallowed the click on it.
test("a toast does not cover any button at the end of the page", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "settings");
  await page.getByTestId("setting-invitationLinksEnabled").click();
  await page.getByTestId("settings-save").click();
  const toast = page.getByTestId("toast-settings-saved");
  await expect(toast).toBeVisible();

  const remove = page.getByTestId("delete-space");
  await remove.scrollIntoViewIfNeeded();
  const toastBox = await toast.boundingBox();
  const buttonBox = await remove.boundingBox();
  const viewport = page.viewportSize();
  if (toastBox === null || buttonBox === null || viewport === null) {
    throw new Error("Toast, button or window has no dimensions");
  }
  // Top center: in the upper half of the window and above the button at the end of the page.
  expect(toastBox.y + toastBox.height).toBeLessThan(viewport.height / 2);
  expect(toastBox.y + toastBox.height).toBeLessThan(buttonBox.y);
  expect(Math.abs(toastBox.x + toastBox.width / 2 - viewport.width / 2)).toBeLessThan(viewport.width / 10);

  // The click gets through while the toast is still shown.
  await remove.click();
  await expect(page.getByTestId("delete-space-dialog")).toBeVisible();
});

test("the response 201 to the deletion is a success", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  // This is how the server responds when this call deleted the Space: 201 with the address of the deletion.
  await page.route(
    (url) => DELETION_PATH.test(url.pathname),
    async (route) => {
      const response = await route.fetch();
      const headers = { ...response.headers(), location: new URL(route.request().url()).pathname };
      await route.fulfill({ response, status: 201, headers });
    },
  );

  await deleteSpace(page, space);
  await expect(page.getByTestId("toast-space-deleted")).toBeVisible();
  await expect(page.getByTestId("delete-space-error")).toHaveCount(0);
  await expect(railItem(page, space.slug)).toHaveAttribute("data-deleted", "true");
});

test("after restoring, the server's settings and invitations apply, not those from the cache", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  const invited = newPerson();
  // Both views have loaded their state before the Space is deleted.
  await openView(page, "invitations");
  await inviteByEmail(page, invited.email);
  await openView(page, "settings");
  await expect(page.getByTestId("space-settings-form")).toBeVisible();
  await deleteSpace(page, space);
  await page.getByTestId("restore-space").click();
  await expectInSpace(page, space);

  // Deleting and restoring have changed the Space's version. Saving still succeeds at the first attempt:
  // the form works with the new version, not with the one from before the deletion.
  await openView(page, "settings");
  const renamed = { ...space, name: `${space.name} wieder da` };
  await page.getByTestId("settings-name").fill(renamed.name);
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  await expect(page.getByTestId("conflict-notice")).toHaveCount(0);
  await expectInSpace(page, renamed);

  // The view fetches the invitations again instead of showing the list from before the deletion.
  const asked = page.waitForResponse(
    (response) => response.request().method() === "GET" && INVITATION_LIST_PATH.test(new URL(response.url()).pathname),
  );
  await openView(page, "invitations");
  const list = (await (await asked).json()) as { items: { email?: string | null }[] };
  const stillOpen = list.items.some((invitation) => invitation.email === invited.email);
  await expect(invitationRow(page, invited.email)).toHaveCount(stillOpen ? 1 : 0);
  await expect(page.getByTestId(stillOpen ? "invitation-list" : "invitations-empty")).toBeVisible();
});

test("if restoring fails because of an outdated state, the page then shows the server's state", async ({
  context,
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  await deleteSpace(page, space);
  // The second tab receives no events: it learns that the first one restores the Space only from its own attempt.
  const secondTab = await context.newPage();
  await muteEvents(secondTab);
  await secondTab.goto(page.url());
  await expect(secondTab.getByTestId("deleted-space")).toBeVisible();

  await page.getByTestId("restore-space").click();
  await expectInSpace(page, space);

  // The second tab still considers the Space deleted. Its attempt fails; the list reloads and shows the Space.
  guard.allowStatus(404, DELETION_PATH);
  const refused = secondTab.waitForResponse(
    (response) => response.request().method() === "DELETE" && DELETION_PATH.test(new URL(response.url()).pathname),
  );
  await secondTab.getByTestId("restore-space").click();
  expect((await refused).status()).toBe(404);
  await expectInSpace(secondTab, space);
  await expect(secondTab.getByTestId("deleted-space")).toHaveCount(0);
  await expect(railItem(secondTab, space.slug)).toHaveAttribute("data-deleted", "false");
});

test("once the final removal of a Space has begun, the page says so and offers neither restoring nor exporting", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  await deleteSpace(page, space);
  await expect(page.getByTestId("deleted-space-purge")).toHaveAttribute("data-removing", "false");
  await expect(page.getByTestId("deleted-space-export")).toBeVisible();

  // The removal begins 30 days later, while the page is still open: from then on the server refuses to restore the
  // Space, and its list says why.
  await page.route(
    (url) => SPACE_LIST_PATH.test(url.pathname),
    async (route) => {
      const response = await route.fetch();
      const list = (await response.json()) as { items: { slug: string; deletion?: object | null }[] };
      const items = list.items.map((item) =>
        item.slug === space.slug && item.deletion != null
          ? { ...item, deletion: { ...item.deletion, purgeStartedAt: new Date().toISOString() } }
          : item,
      );
      await route.fulfill({ response, json: { ...list, items } });
    },
  );
  await page.route(
    (url) => DELETION_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(409, "space_purge_started")),
  );
  guard.allowStatus(409, DELETION_PATH);
  await page.getByTestId("restore-space").click();
  await expect(page.getByTestId("deleted-space-purge")).toHaveAttribute("data-removing", "true");
  await expect(page.getByTestId("restore-space")).toHaveCount(0);
  await expect(page.getByTestId("deleted-space-export")).toHaveCount(0);
  await expect(page.getByTestId("restore-error")).toHaveCount(0);
  // The button that had the focus is gone; it stays next to the text that says why.
  await expect(page.locator(":focus").getByTestId("deleted-space-purge")).toBeVisible();
  await expect(railItem(page, space.slug)).toHaveAttribute("data-deleted", "true");
});

test("the error from restoring one Space does not show at the next deleted one", async ({ page, guard }) => {
  await signUp(page, newPerson());
  const first = await createSpace(page);
  await openView(page, "settings");
  await deleteSpace(page, first);
  const second = await createSpace(page);
  await openView(page, "settings");
  await deleteSpace(page, second);

  guard.allowStatus(500, DELETION_PATH);
  await page.route(
    (url) => DELETION_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(500, "internal")),
  );
  await page.getByTestId("restore-space").click();
  await expect(page.getByTestId("restore-error")).toHaveAttribute("data-code", "internal");
  await expect(page).toHaveTitle(`${second.name} ist gelöscht · Nacho`);

  // The other deleted Space shows its own view, without the error from the first attempt.
  await railItem(page, first.slug).click();
  await expect(page).toHaveTitle(`${first.name} ist gelöscht · Nacho`);
  await expect(page.getByTestId("deleted-space")).toBeVisible();
  await expect(page.getByTestId("restore-space")).toBeEnabled();
  await expect(page.getByTestId("restore-error")).toHaveCount(0);
});

test("whoever is already in as many Spaces as an account may be learns when restoring what helps", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  await deleteSpace(page, space);

  // No test creates fifty Spaces; the server's integration test checks its response at the limit.
  guard.allowStatus(429, DELETION_PATH);
  await page.route(
    (url) => DELETION_PATH.test(url.pathname),
    (route) => route.fulfill(apiError(429, "limit_reached")),
  );
  await page.getByTestId("restore-space").click();
  const note = page.getByTestId("restore-error");
  await expect(note).toHaveAttribute("data-code", "limit_reached");
  await expect(note).toContainText("höchstens 50 Spaces");
  await expect(page.getByTestId("restore-space")).toBeEnabled();
});

test("an icon that the font draws as several glyphs stays in its tile", async ({ page }) => {
  await signUp(page, newPerson());
  const space = await createSpace(page);
  await openView(page, "settings");
  // Built like an emoji from several parts, but not one that any font knows as a single glyph.
  await page.getByTestId("settings-icon").fill("🌮\u200d🚀\u200d💬\u200d🏡");
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();

  const icon = railItem(page, space.slug).getByTestId("space-icon");
  await expect(icon).toHaveCSS("overflow", "hidden");
  const fits = await icon.evaluate((box) => box.scrollHeight <= box.clientHeight);
  expect(fits, "the icon wraps inside the tile and overflows onto its neighbors").toBe(true);
});

test("input fields and switched-off switches stand out with their tokens, in light and dark", async ({ page }) => {
  await signUp(page, newPerson());
  await createSpace(page);
  await openView(page, "settings");
  const off = page.getByTestId("setting-invitationLinksEnabled");
  await off.click();
  await page.getByTestId("settings-save").click();
  await expect(page.getByTestId("toast-settings-saved")).toBeVisible();
  const controls: string[] = [];

  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const control = await tokenColor(page, "control");
    controls.push(control);
    // A field's border is stronger than the line between surfaces; a unit test verifies the contrast.
    expect(control).not.toBe(await tokenColor(page, "border"));
    await expect(page.getByTestId("settings-name")).toHaveCSS("border-top-color", control);
    await expect(page.getByTestId("settings-icon")).toHaveCSS("border-top-color", control);
    // Also the read-only field.
    await expect(page.getByTestId("settings-slug")).toHaveCSS("border-top-color", control);
    // The track of the switched-off switch has the color of secondary text, not of the faint line.
    await expect(off).toHaveAttribute("aria-checked", "false");
    await expect(off).toHaveCSS("background-color", await tokenColor(page, "muted"));
  }
  // The token has its own value for each color scheme.
  expect(controls[0]).not.toBe(controls[1]);

  // The select in the profile has the same border.
  await openProfile(page);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.getByTestId("profile-locale")).toHaveCSS("border-top-color", await tokenColor(page, "control"));
    await expect(page.getByTestId("profile-name")).toHaveCSS("border-top-color", await tokenColor(page, "control"));
  }
});
