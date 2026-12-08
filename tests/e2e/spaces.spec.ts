import type { Route } from "@playwright/test";
import {
  apiError,
  confirmAlert,
  conversationUrl,
  createSpace,
  expectInSpace,
  newSpace,
  openView,
  railItem,
  signUp,
  spacePath,
  submitSpace,
} from "./support/app.ts";
import { mainChannel } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

interface SpaceList {
  items: { id: string; slug: string }[];
}

test("a created Space shows in the rail and survives a reload", async ({ page }) => {
  await signUp(page, newPerson());

  // The start page without a Space offers creating one itself.
  const space = newSpace();
  await page.getByTestId("start-create-space").click();
  await submitSpace(page, space);
  await expectInSpace(page, space);
  // A new Space opens in its main channel.
  await expect(page).toHaveURL(conversationUrl(space.slug));
  await expect(page.getByTestId("space-sidebar")).toHaveAttribute("data-role", "owner");
  // Whoever creates it is the first member.
  await openView(page, "members");
  await expect(page).toHaveURL(new RegExp(`${spacePath(space.slug)}$`));
  await expect(page.getByTestId("member-row")).toHaveCount(1);

  await page.reload();
  await expectInSpace(page, space);
  await expect(page.getByTestId("space-rail-item")).toHaveCount(1);
});

test("the list of Spaces comes in pages, and the rail shows all of them", async ({ page }) => {
  await signUp(page, newPerson());
  const first = await createSpace(page);
  const second = await createSpace(page);

  // Only someone in more than a hundred Spaces has more than one page. So the test itself splits the server's response
  // into pages of one Space; the server's integration test checks that the server pages.
  const asked: (string | null)[] = [];
  // The call at startup brings the first page; from there the rail reads on through the list's route.
  await page.route(
    (url) => url.pathname === "/api/v1/bootstrap",
    async (route) => {
      const response = await route.fetch();
      const whole = (await response.json()) as { spaces: SpaceList };
      asked.push(null);
      const nextCursor = whole.spaces.items.length > 1 ? "1" : null;
      await route.fulfill({
        response,
        json: { ...whole, spaces: { items: whole.spaces.items.slice(0, 1), nextCursor } },
      });
    },
  );
  await page.route(
    (url) => url.pathname === "/api/v1/spaces",
    async (route) => {
      if (route.request().method() !== "GET") {
        await route.fallback();
        return;
      }
      const url = new URL(route.request().url());
      const cursor = url.searchParams.get("cursor");
      asked.push(cursor);
      url.searchParams.delete("cursor");
      const response = await route.fetch({ url: url.toString() });
      const whole = (await response.json()) as SpaceList;
      const index = cursor === null ? 0 : Number(cursor);
      const nextCursor = index + 1 < whole.items.length ? String(index + 1) : null;
      await route.fulfill({ response, json: { items: whole.items.slice(index, index + 1), nextCursor } });
    },
  );
  await page.reload();
  await expect(page.getByTestId("space-rail-item")).toHaveCount(2);
  await expect(railItem(page, first.slug)).toBeVisible();
  await expect(railItem(page, second.slug)).toBeVisible();
  // The first greeting of the real-time connection reloads the startup data and the list exactly once, again across
  // both pages. Only after that does nobody ask for the test's cursor anymore: without the handlers it would reach
  // the server, which refuses it.
  await expect.poll(() => asked).toEqual([null, "1", null, "1"]);
  // The Space from the second page can be opened too.
  const last = [first, second].sort((a, b) => a.name.localeCompare(b.name))[1] ?? second;
  await railItem(page, last.slug).click();
  await expectInSpace(page, last);
  // The handler of the last page may still be running; if the test ended before it, it would hit the closed context.
  await page.unrouteAll({ behavior: "wait" });
});

test("a Space gets an icon when created; an invalid one shows as an error at the field only after submitting", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = newSpace();
  await page.getByTestId("create-space").click();
  await page.getByTestId("space-name-input").fill(space.name);
  await page.getByTestId("space-slug-input").fill(space.slug);

  // Letters are not an icon. As long as nobody submits, the field does not complain.
  await page.getByTestId("space-icon-input").fill("ab");
  await expect(page.getByTestId("space-icon-input")).toHaveValue("ab");
  await expect(page.getByTestId("space-icon-input-error")).toHaveCount(0);
  await page.getByTestId("create-space-submit").click();
  await expect(page.getByTestId("space-icon-input-error")).toHaveAttribute("data-code", "invalid");
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await expect(page.getByTestId("space-rail-item")).toHaveCount(0);

  // A suggestion fills the field and is marked as selected.
  const suggestion = page.locator('[data-testid="space-icon-suggestion"][data-icon="🚀"]');
  await suggestion.click();
  await expect(page.getByTestId("space-icon-input")).toHaveValue("🚀");
  await expect(suggestion).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("create-space-submit").click();
  await expectInSpace(page, space);
  await expect(railItem(page, space.slug)).toHaveAttribute("data-icon", "🚀");

  // The icon is stored, not just displayed.
  await page.reload();
  await expect(railItem(page, space.slug)).toHaveAttribute("data-icon", "🚀");
  await openView(page, "settings");
  await expect(page.getByTestId("settings-icon")).toHaveValue("🚀");
});

test("if the server refuses the name, its error shows at the field and the dialog stays open", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = newSpace();
  // The server checks more than the client, such as invisible characters; the response names the field.
  guard.allowStatus(400, "/api/v1/spaces");
  await page.route("**/api/v1/spaces", async (route) => {
    if (route.request().method() === "POST") {
      await route.fulfill(apiError(400, "invalid_request", [{ field: "name", code: "invalid" }]));
    } else {
      await route.fallback();
    }
  });

  await page.getByTestId("create-space").click();
  await submitSpace(page, space);
  await expect(page.getByTestId("space-name-input-error")).toHaveAttribute("data-code", "invalid");
  // The error belongs to the field; there is no second, general message for it.
  await expect(page.getByTestId("create-space-error")).toHaveCount(0);
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await expect(page.getByTestId("space-name-input")).toHaveValue(space.name);
});

test("if the account has no name, creating a Space says exactly that", async ({ page, guard }) => {
  await signUp(page, newPerson());
  guard.allowStatus(409, "/api/v1/spaces");
  await page.route("**/api/v1/spaces", async (route) => {
    if (route.request().method() === "POST") {
      await route.fulfill(apiError(409, "name_required"));
    } else {
      await route.fallback();
    }
  });

  await page.getByTestId("create-space").click();
  await submitSpace(page, newSpace());
  const error = page.getByTestId("create-space-error");
  await expect(error).toHaveAttribute("data-code", "name_required");
  // The text comes from the catalog and is not the one for unknown errors.
  await expect(error).toContainText("Namen");
  await expect(error).toContainText("e2e-name_required");
});

test("the buttons of the Space rail are 40 pixels in size", async ({ page }) => {
  await signUp(page, newPerson());
  for (const testId of ["create-space", "account-invitations-button"]) {
    const box = await page.getByTestId(testId).boundingBox();
    expect(box, testId).toMatchObject({ width: 40, height: 40 });
  }
});

test("the window carries the title of the view and the name of the Space", async ({ page }) => {
  await signUp(page, newPerson());
  await expect(page).toHaveTitle("Start · Nacho");

  // A Space opens in its main channel.
  const first = await createSpace(page);
  const firstMain = await mainChannel(page, first);
  await expect(page).toHaveTitle(`#${firstMain.name} · ${first.name} · Nacho`);
  await openView(page, "members");
  await expect(page).toHaveTitle(`Mitglieder · ${first.name} · Nacho`);
  await openView(page, "invitations");
  await expect(page).toHaveTitle(`Einladungen · ${first.name} · Nacho`);
  await openView(page, "settings");
  await expect(page).toHaveTitle(`Einstellungen · ${first.name} · Nacho`);

  // Another Space, the same view: the title names the new one.
  const second = await createSpace(page);
  const secondMain = await mainChannel(page, second);
  await expect(page).toHaveTitle(`#${secondMain.name} · ${second.name} · Nacho`);
  await openView(page, "members");
  await expect(page).toHaveTitle(`Mitglieder · ${second.name} · Nacho`);
  await railItem(page, first.slug).click();
  await expectInSpace(page, first);
  await expect(page).toHaveTitle(`#${firstMain.name} · ${first.name} · Nacho`);
  await openView(page, "members");
  await expect(page).toHaveTitle(`Mitglieder · ${first.name} · Nacho`);

  // A page without a Space has its title too, and the title of the last Space does not linger.
  await page.goto(spacePath("gibt-es-nicht"));
  await expect(page.getByTestId("space-not-found")).toBeVisible();
  await expect(page).toHaveTitle("Space nicht gefunden · Nacho");
  await page.goto("/gibt-es-nicht");
  await expect(page.getByTestId("not-found")).toBeVisible();
  await expect(page).toHaveTitle("Seite nicht gefunden · Nacho");
});

test('after closing the "Create a space" dialog, focus is back on its trigger', async ({ page }) => {
  await signUp(page, newPerson());

  // Opened from the Space rail.
  await page.getByTestId("create-space").click();
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("create-space-dialog")).toBeHidden();
  await expect(page.getByTestId("create-space")).toBeFocused();

  // Opened from the start page: the dialog has no trigger of its own and remembers where it came from.
  await page.getByTestId("start-create-space").click();
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("create-space-dialog")).toBeHidden();
  await expect(page.getByTestId("start-create-space")).toBeFocused();
});

test('if the right to create Spaces is gone while the dialog is open, focus stays nearby after closing', async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  // The installation now leaves creating Spaces to platform admins (docs/specification.md 3.17): the server refuses, and
  // the account the page loads again afterwards says so. Both are played to the page while the dialog is open.
  guard.allowStatus(403, /^\/api\/v1\/spaces$/);
  const refuse = (route: Route) =>
    route.request().method() === "POST" ? route.fulfill(apiError(403, "forbidden")) : route.fallback();
  const withoutRight = async (route: Route) => {
    if (route.request().method() !== "GET") {
      return route.fallback();
    }
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...(await response.json()), canCreateSpaces: false } });
  };
  const restrict = async () => {
    await page.route("**/api/v1/spaces", refuse);
    await page.route("**/api/v1/account", withoutRight);
  };
  const submitRefused = async () => {
    await submitSpace(page, newSpace());
    await expect(page.getByTestId("create-space-error")).toHaveAttribute("data-code", "forbidden");
    await expect(page.getByTestId("create-space")).toHaveCount(0);
    await expect(page.getByTestId("start-create-space")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await confirmAlert(page);
    await expect(page.getByTestId("create-space-dialog")).toBeHidden();
  };

  // Opened from the Space rail: focus goes to the first usable element of the rail instead of the button.
  await page.getByTestId("create-space").click();
  await restrict();
  await submitRefused();
  await expect(page.getByTestId("space-rail").locator(":focus")).toHaveCount(1);

  // Opened from the start page without an invitation: the section of the invitations holds focus.
  await page.unroute("**/api/v1/spaces", refuse);
  await page.unroute("**/api/v1/account", withoutRight);
  await page.reload();
  await expect(page.getByTestId("account-invitations-empty")).toBeVisible();
  await page.getByTestId("start-create-space").click();
  await restrict();
  await submitRefused();
  await expect(page.getByRole("region", { name: "Offene Einladungen" })).toBeFocused();
});

test('unsaved input in the "Create a space" dialog: closing asks for confirmation', async ({ page }) => {
  await signUp(page, newPerson());
  await page.getByTestId("create-space").click();
  await page.getByTestId("space-name-input").fill("Entwurf");

  // "Cancel" in the confirmation prompt leaves the dialog open with the input.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-cancel").click();
  await expect(page.getByTestId("alert-dialog")).toBeHidden();
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await expect(page.getByTestId("space-name-input")).toHaveValue("Entwurf");

  // Once confirmed, it closes; the next one starts empty.
  await page.keyboard.press("Escape");
  await page.getByTestId("alert-confirm").click();
  await expect(page.getByTestId("create-space-dialog")).toBeHidden();
  await expect(page.getByTestId("create-space")).toBeFocused();
  await page.getByTestId("create-space").click();
  await expect(page.getByTestId("space-name-input")).toHaveValue("");
});

test("the address follows the name, and a taken one shows as an error at the field", async ({ page, guard }) => {
  await signUp(page, newPerson());
  guard.allowStatus(409, "/api/v1/spaces");
  const first = await createSpace(page);

  await page.getByTestId("create-space").click();
  await page.getByTestId("space-name-input").fill("Größe & Überfluss");
  await expect(page.getByTestId("space-slug-input")).toHaveValue("groesse-ueberfluss");

  // The client already checks what the address may not be: after submitting, not while typing.
  await page.getByTestId("space-slug-input").fill("Nicht erlaubt");
  await expect(page.getByTestId("space-slug-input")).toHaveValue("Nicht erlaubt");
  await expect(page.getByTestId("space-slug-input-error")).toHaveCount(0);
  await page.getByTestId("create-space-submit").click();
  await expect(page.getByTestId("space-slug-input-error")).toHaveAttribute("data-code", "invalid");

  // Only the server knows whether it is taken; the response shows at the same field, and the dialog stays open.
  await page.getByTestId("space-slug-input").fill(first.slug);
  await page.getByTestId("create-space-submit").click();
  await expect(page.getByTestId("space-slug-input-error")).toHaveAttribute("data-code", "taken");
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await expect(page.getByTestId("space-rail-item")).toHaveCount(1);

  const second = newSpace();
  await page.getByTestId("space-name-input").fill(second.name);
  await page.getByTestId("space-slug-input").fill(second.slug);
  await page.getByTestId("create-space-submit").click();
  await expectInSpace(page, second);
  await expect(page.getByTestId("space-rail-item")).toHaveCount(2);
});

test("the start page leads into the most recently opened Space", async ({ page }) => {
  await signUp(page, newPerson());
  const first = await createSpace(page);
  const second = await createSpace(page);

  await page.goto("/");
  await expectInSpace(page, second);

  await railItem(page, first.slug).click();
  await expectInSpace(page, first);
  await page.goto("/");
  await expectInSpace(page, first);
});

test("someone else's Space cannot be found and gives nothing away", async ({ page, newSession }) => {
  const anna = newPerson();
  await signUp(page, anna);
  const annasSpace = await createSpace(page);
  // Anna is in the main channel of her Space; its address is the one Ben is about to try.
  await expect(page).toHaveURL(conversationUrl(annasSpace.slug));
  const annasChannel = new URL(page.url()).pathname;

  const ben = newPerson();
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  const bensSpace = await createSpace(bensPage);

  // Every view of the other Space says the same, in Ben's own shell and without a piece of its content.
  const views = (["members", "invitations", "settings"] as const).map((view) => spacePath(annasSpace.slug, view));
  for (const path of [...views, annasChannel]) {
    await bensPage.goto(path);
    await expect(bensPage.getByTestId("space-not-found")).toBeVisible();
    await expect(bensPage.getByTestId("space-rail")).toBeVisible();
    await expect(bensPage.getByTestId("space-sidebar")).toHaveCount(0);
    await expect(bensPage.getByTestId("member-row")).toHaveCount(0);
    await expect(bensPage.getByTestId("invitation-row")).toHaveCount(0);
    await expect(bensPage.getByTestId("space-settings-form")).toHaveCount(0);
    await expect(bensPage.getByTestId("conversation")).toHaveCount(0);
  }
  await expect(bensPage.getByTestId("space-rail-item")).toHaveCount(1);
  await expect(railItem(bensPage, bensSpace.slug)).toBeVisible();

  // The API too answers Ben as if Anna's Space did not exist.
  const annasList = (await (await page.request.get("/api/v1/spaces")).json()) as SpaceList;
  const annasId = annasList.items.find((space) => space.slug === annasSpace.slug)?.id;
  expect(annasId).toBeTruthy();
  const bensList = (await (await bensPage.request.get("/api/v1/spaces")).json()) as SpaceList;
  expect(bensList.items.map((space) => space.slug)).toEqual([bensSpace.slug]);
  for (const path of ["", "/members", "/invitations", "/conversations"]) {
    const response = await bensPage.request.get(`/api/v1/spaces/${annasId}${path}`);
    expect(response.status(), `GET /api/v1/spaces/{Anna's Space}${path}`).toBe(404);
  }

  // Nothing has changed for Anna.
  await page.reload();
  await expectInSpace(page, annasSpace);
  await openView(page, "members");
  await expect(page.getByTestId("member-row")).toHaveCount(1);
});
