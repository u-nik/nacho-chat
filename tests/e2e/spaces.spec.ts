import { createSpace, expectInSpace, newSpace, railItem, signUp, spacePath, submitSpace } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import { newPerson } from "./support/keycloak.ts";

interface SpaceList {
  items: { id: string; slug: string }[];
}

test("ein angelegter Space steht in der Leiste und übersteht das Neuladen", async ({ page }) => {
  await signUp(page, newPerson());

  // Die Startseite ohne Space bietet das Anlegen selbst an.
  const space = newSpace();
  await page.getByTestId("start-create-space").click();
  await submitSpace(page, space);
  await expectInSpace(page, space);
  await expect(page).toHaveURL(new RegExp(`${spacePath(space.slug)}$`));
  await expect(page.getByTestId("space-sidebar")).toHaveAttribute("data-role", "owner");
  // Wer anlegt, ist das erste Mitglied.
  await expect(page.getByTestId("member-row")).toHaveCount(1);

  await page.reload();
  await expectInSpace(page, space);
  await expect(page.getByTestId("space-rail-item")).toHaveCount(1);
});

test("die Adresse folgt dem Namen, und eine vergebene steht als Fehler am Feld", async ({ page }) => {
  await signUp(page, newPerson());
  const first = await createSpace(page);

  await page.getByTestId("create-space").click();
  await page.getByTestId("space-name-input").fill("Größe & Überfluss");
  await expect(page.getByTestId("space-slug-input")).toHaveValue("groesse-ueberfluss");

  // Was die Adresse nicht sein darf, prüft schon der Client.
  await page.getByTestId("space-slug-input").fill("Nicht erlaubt");
  await page.getByTestId("create-space-submit").click();
  await expect(page.getByTestId("space-slug-input-error")).toHaveAttribute("data-code", "invalid");

  // Ob sie vergeben ist, weiß nur der Server; die Antwort steht am selben Feld, und der Dialog bleibt offen.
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

test("die Startseite führt in den zuletzt geöffneten Space", async ({ page }) => {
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

test("ein fremder Space ist nicht zu finden und gibt nichts preis", async ({ page, newSession }) => {
  const anna = newPerson();
  await signUp(page, anna);
  const annasSpace = await createSpace(page);

  const ben = newPerson();
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  const bensSpace = await createSpace(bensPage);

  // Jede Ansicht des fremden Space sagt dasselbe, im eigenen Grundgerüst und ohne ein Stück seines Inhalts.
  for (const view of ["members", "invitations", "settings"] as const) {
    await bensPage.goto(spacePath(annasSpace.slug, view));
    await expect(bensPage.getByTestId("space-not-found")).toBeVisible();
    await expect(bensPage.getByTestId("space-rail")).toBeVisible();
    await expect(bensPage.getByTestId("space-sidebar")).toHaveCount(0);
    await expect(bensPage.getByTestId("member-row")).toHaveCount(0);
    await expect(bensPage.getByTestId("invitation-row")).toHaveCount(0);
    await expect(bensPage.getByTestId("space-settings-form")).toHaveCount(0);
  }
  await expect(bensPage.getByTestId("space-rail-item")).toHaveCount(1);
  await expect(railItem(bensPage, bensSpace.slug)).toBeVisible();

  // Auch die API antwortet Ben, als gäbe es Annas Space nicht.
  const annasList = (await (await page.request.get("/api/v1/spaces")).json()) as SpaceList;
  const annasId = annasList.items.find((space) => space.slug === annasSpace.slug)?.id;
  expect(annasId).toBeTruthy();
  const bensList = (await (await bensPage.request.get("/api/v1/spaces")).json()) as SpaceList;
  expect(bensList.items.map((space) => space.slug)).toEqual([bensSpace.slug]);
  for (const path of ["", "/members", "/invitations"]) {
    const response = await bensPage.request.get(`/api/v1/spaces/${annasId}${path}`);
    expect(response.status(), `GET /api/v1/spaces/{Annas Space}${path}`).toBe(404);
  }

  // Für Anna hat sich nichts geändert.
  await page.reload();
  await expectInSpace(page, annasSpace);
  await expect(page.getByTestId("member-row")).toHaveCount(1);
});
