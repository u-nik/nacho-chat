import {
  apiError,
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

test("ein angelegter Space steht in der Leiste und übersteht das Neuladen", async ({ page }) => {
  await signUp(page, newPerson());

  // Die Startseite ohne Space bietet das Anlegen selbst an.
  const space = newSpace();
  await page.getByTestId("start-create-space").click();
  await submitSpace(page, space);
  await expectInSpace(page, space);
  // Ein neuer Space öffnet in seinem Haupt-Channel.
  await expect(page).toHaveURL(conversationUrl(space.slug));
  await expect(page.getByTestId("space-sidebar")).toHaveAttribute("data-role", "owner");
  // Wer anlegt, ist das erste Mitglied.
  await openView(page, "members");
  await expect(page).toHaveURL(new RegExp(`${spacePath(space.slug)}$`));
  await expect(page.getByTestId("member-row")).toHaveCount(1);

  await page.reload();
  await expectInSpace(page, space);
  await expect(page.getByTestId("space-rail-item")).toHaveCount(1);
});

test("die Liste der Spaces kommt in Seiten, und die Leiste zeigt alle", async ({ page }) => {
  await signUp(page, newPerson());
  const first = await createSpace(page);
  const second = await createSpace(page);

  // Mehr als eine Seite hat nur, wer in über hundert Spaces ist. Der Test teilt die Antwort des Servers deshalb selbst
  // in Seiten von einem Space; dass der Server blättert, prüft sein Integrationstest.
  const asked: (string | null)[] = [];
  // Die erste Seite bringt der Aufruf beim Start mit; von dort liest die Leiste auf der Route der Liste weiter.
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
  // Der erste Gruß der Echtzeit-Verbindung lädt Start und Liste genau einmal nach, wieder über beide Seiten. Erst
  // danach fragt niemand mehr nach dem Cursor des Tests: Ohne die Handler käme er beim Server an, und der lehnt ihn ab.
  await expect.poll(() => asked).toEqual([null, "1", null, "1"]);
  // Auch der Space von der zweiten Seite lässt sich öffnen.
  const last = [first, second].sort((a, b) => a.name.localeCompare(b.name))[1] ?? second;
  await railItem(page, last.slug).click();
  await expectInSpace(page, last);
  // Der Handler der letzten Seite kann noch laufen; endete der Test vor ihm, träfe er auf den geschlossenen Kontext.
  await page.unrouteAll({ behavior: "wait" });
});

test("ein Space bekommt beim Anlegen ein Icon; ein ungültiges steht erst nach dem Absenden als Fehler am Feld", async ({
  page,
}) => {
  await signUp(page, newPerson());
  const space = newSpace();
  await page.getByTestId("create-space").click();
  await page.getByTestId("space-name-input").fill(space.name);
  await page.getByTestId("space-slug-input").fill(space.slug);

  // Buchstaben sind kein Icon. Solange niemand absendet, mahnt das Feld nicht.
  await page.getByTestId("space-icon-input").fill("ab");
  await expect(page.getByTestId("space-icon-input")).toHaveValue("ab");
  await expect(page.getByTestId("space-icon-input-error")).toHaveCount(0);
  await page.getByTestId("create-space-submit").click();
  await expect(page.getByTestId("space-icon-input-error")).toHaveAttribute("data-code", "invalid");
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await expect(page.getByTestId("space-rail-item")).toHaveCount(0);

  // Ein Vorschlag füllt das Feld und ist als gewählt markiert.
  const suggestion = page.locator('[data-testid="space-icon-suggestion"][data-icon="🚀"]');
  await suggestion.click();
  await expect(page.getByTestId("space-icon-input")).toHaveValue("🚀");
  await expect(suggestion).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("create-space-submit").click();
  await expectInSpace(page, space);
  await expect(railItem(page, space.slug)).toHaveAttribute("data-icon", "🚀");

  // Das Icon ist gespeichert, nicht nur angezeigt.
  await page.reload();
  await expect(railItem(page, space.slug)).toHaveAttribute("data-icon", "🚀");
  await openView(page, "settings");
  await expect(page.getByTestId("settings-icon")).toHaveValue("🚀");
});

test("lehnt der Server den Namen ab, steht sein Fehler am Feld und der Dialog bleibt offen", async ({
  page,
  guard,
}) => {
  await signUp(page, newPerson());
  const space = newSpace();
  // Der Server prüft mehr als der Client, etwa unsichtbare Zeichen; die Antwort nennt das Feld.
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
  // Der Fehler gehört zum Feld; eine zweite, allgemeine Meldung gibt es dafür nicht.
  await expect(page.getByTestId("create-space-error")).toHaveCount(0);
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await expect(page.getByTestId("space-name-input")).toHaveValue(space.name);
});

test("fehlt dem Account der Name, sagt das Anlegen eines Space genau das", async ({ page, guard }) => {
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
  // Der Text kommt aus dem Katalog und ist nicht der für unbekannte Fehler.
  await expect(error).toContainText("Namen");
  await expect(error).toContainText("e2e-name_required");
});

test("die Schaltflächen der Space-Leiste sind 40 Pixel groß", async ({ page }) => {
  await signUp(page, newPerson());
  for (const testId of ["create-space", "account-invitations-button"]) {
    const box = await page.getByTestId(testId).boundingBox();
    expect(box, testId).toMatchObject({ width: 40, height: 40 });
  }
});

test("das Fenster trägt den Titel der Ansicht und den Namen des Space", async ({ page }) => {
  await signUp(page, newPerson());
  await expect(page).toHaveTitle("Start · Nacho");

  // Ein Space öffnet in seinem Haupt-Channel.
  const first = await createSpace(page);
  const firstMain = await mainChannel(page, first);
  await expect(page).toHaveTitle(`#${firstMain.name} · ${first.name} · Nacho`);
  await openView(page, "members");
  await expect(page).toHaveTitle(`Mitglieder · ${first.name} · Nacho`);
  await openView(page, "invitations");
  await expect(page).toHaveTitle(`Einladungen · ${first.name} · Nacho`);
  await openView(page, "settings");
  await expect(page).toHaveTitle(`Einstellungen · ${first.name} · Nacho`);

  // Ein anderer Space, dieselbe Ansicht: Der Titel nennt den neuen.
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

  // Auch eine Seite ohne Space hat ihren Titel, und er bleibt nicht vom letzten Space stehen.
  await page.goto(spacePath("gibt-es-nicht"));
  await expect(page.getByTestId("space-not-found")).toBeVisible();
  await expect(page).toHaveTitle("Space nicht gefunden · Nacho");
  await page.goto("/gibt-es-nicht");
  await expect(page.getByTestId("not-found")).toBeVisible();
  await expect(page).toHaveTitle("Seite nicht gefunden · Nacho");
});

test("nach dem Schließen des Dialogs „Space anlegen“ liegt der Fokus wieder auf seinem Auslöser", async ({ page }) => {
  await signUp(page, newPerson());

  // Geöffnet über die Space-Leiste.
  await page.getByTestId("create-space").click();
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("create-space-dialog")).toBeHidden();
  await expect(page.getByTestId("create-space")).toBeFocused();

  // Geöffnet über die Startseite: Der Dialog hat keinen eigenen Auslöser und merkt sich, woher er kam.
  await page.getByTestId("start-create-space").click();
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("create-space-dialog")).toBeHidden();
  await expect(page.getByTestId("start-create-space")).toBeFocused();
});

test("ungespeicherte Eingaben im Dialog „Space anlegen“: Schließen fragt nach", async ({ page }) => {
  await signUp(page, newPerson());
  await page.getByTestId("create-space").click();
  await page.getByTestId("space-name-input").fill("Entwurf");

  // „Abbrechen“ der Rückfrage lässt den Dialog mit der Eingabe stehen.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("alert-dialog")).toBeVisible();
  await page.getByTestId("alert-cancel").click();
  await expect(page.getByTestId("alert-dialog")).toBeHidden();
  await expect(page.getByTestId("create-space-dialog")).toBeVisible();
  await expect(page.getByTestId("space-name-input")).toHaveValue("Entwurf");

  // Bestätigt, schließt er; der nächste beginnt leer.
  await page.keyboard.press("Escape");
  await page.getByTestId("alert-confirm").click();
  await expect(page.getByTestId("create-space-dialog")).toBeHidden();
  await expect(page.getByTestId("create-space")).toBeFocused();
  await page.getByTestId("create-space").click();
  await expect(page.getByTestId("space-name-input")).toHaveValue("");
});

test("die Adresse folgt dem Namen, und eine vergebene steht als Fehler am Feld", async ({ page, guard }) => {
  await signUp(page, newPerson());
  guard.allowStatus(409, "/api/v1/spaces");
  const first = await createSpace(page);

  await page.getByTestId("create-space").click();
  await page.getByTestId("space-name-input").fill("Größe & Überfluss");
  await expect(page.getByTestId("space-slug-input")).toHaveValue("groesse-ueberfluss");

  // Was die Adresse nicht sein darf, prüft schon der Client: nach dem Absenden, nicht schon beim Tippen.
  await page.getByTestId("space-slug-input").fill("Nicht erlaubt");
  await expect(page.getByTestId("space-slug-input")).toHaveValue("Nicht erlaubt");
  await expect(page.getByTestId("space-slug-input-error")).toHaveCount(0);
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
  // Anna steht im Haupt-Channel ihres Space; seine Adresse ist die, die Ben gleich probiert.
  await expect(page).toHaveURL(conversationUrl(annasSpace.slug));
  const annasChannel = new URL(page.url()).pathname;

  const ben = newPerson();
  const bensPage = await newSession();
  await signUp(bensPage, ben);
  const bensSpace = await createSpace(bensPage);

  // Jede Ansicht des fremden Space sagt dasselbe, im eigenen Grundgerüst und ohne ein Stück seines Inhalts.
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

  // Auch die API antwortet Ben, als gäbe es Annas Space nicht.
  const annasList = (await (await page.request.get("/api/v1/spaces")).json()) as SpaceList;
  const annasId = annasList.items.find((space) => space.slug === annasSpace.slug)?.id;
  expect(annasId).toBeTruthy();
  const bensList = (await (await bensPage.request.get("/api/v1/spaces")).json()) as SpaceList;
  expect(bensList.items.map((space) => space.slug)).toEqual([bensSpace.slug]);
  for (const path of ["", "/members", "/invitations", "/conversations"]) {
    const response = await bensPage.request.get(`/api/v1/spaces/${annasId}${path}`);
    expect(response.status(), `GET /api/v1/spaces/{Annas Space}${path}`).toBe(404);
  }

  // Für Anna hat sich nichts geändert.
  await page.reload();
  await expectInSpace(page, annasSpace);
  await openView(page, "members");
  await expect(page.getByTestId("member-row")).toHaveCount(1);
});
