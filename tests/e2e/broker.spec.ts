import type { Page } from "@playwright/test";
import { expectShell, signUp } from "./support/app.ts";
import { expect, test } from "./support/fixtures.ts";
import {
  confirmAddress,
  expectAccountExists,
  linkExistingAccount,
  newPerson,
  type Person,
  signInThrough,
} from "./support/keycloak.ts";
import {
  adminAccess,
  createProviderAccount,
  newProvider,
  removeProvider,
  setUpProvider,
} from "./support/keycloak-admin.ts";

// Google und Microsoft lassen sich ohne Zugangsdaten nicht ansprechen. Den Weg durch Keycloak und die
// Anwendung prüft ein Stellvertreter: ein Anbieter, den dieser Lauf selbst einrichtet (docs/spezifikation.md 5.3).
// Der Anbieter gehört allen Tests dieser Datei, deshalb laufen sie nacheinander in einem Prozess.
test.describe.configure({ mode: "serial" });
// Wer Playwright ohne die Aufgabe startet, hat keinen Zugang; `task test:e2e` reicht ihn durch und bricht ohne ihn ab.
test.skip(!adminAccess, "ohne Zugang zur Admin-API von Keycloak");

// Die Namen stehen fest, bevor etwas angelegt ist: So räumt `afterAll` auch ab, was ein gescheitertes Einrichten hinterlässt.
const provider = newProvider();

test.beforeAll(async () => {
  await setUpProvider(provider);
});

test.afterAll(async () => {
  await removeProvider(provider);
});

async function expectName(page: Page, person: Person): Promise<void> {
  await page.getByTestId("account-menu").click();
  await expect(page.getByTestId("account-name")).toHaveText(person.name);
}

test("über einen Anbieter, dessen Adressen als bestätigt gelten, geht es ohne Umweg in die Anwendung", async ({
  page,
}) => {
  const person = newPerson();
  await createProviderAccount(provider, person);

  await page.goto("/auth/login");
  await signInThrough(page, provider.trusted, provider.realm, person);

  // Den Namen bringt der Anbieter mit; die Anwendung fragt nicht noch einmal danach.
  await expectShell(page, person);
  await expectName(page, person);
});

test("bürgt der Anbieter nicht für die Adresse, bestätigt die Person sie über den Link aus der E-Mail", async ({
  page,
}) => {
  const person = newPerson();
  await createProviderAccount(provider, person);

  await page.goto("/auth/login");
  await signInThrough(page, provider.untrusted, provider.realm, person);
  await confirmAddress(page, person);

  await expectShell(page, person);
  await expectName(page, person);
});

test("meldet ein vertrauter Anbieter die Adresse als unbestätigt, lässt Keycloak sie trotzdem bestätigen", async ({
  page,
}) => {
  const person = newPerson();
  await createProviderAccount(provider, person, { emailVerified: false });

  await page.goto("/auth/login");
  await signInThrough(page, provider.trusted, provider.realm, person);
  await confirmAddress(page, person);

  await expectShell(page, person);
});

// Ob Keycloak der Adresse des Anbieters traut, ändert hier nichts: Einen bestehenden Account gibt es nie auf sein Wort hin.
for (const [level, alias] of [
  ["vertraut", provider.trusted],
  ["nicht vertraut", provider.untrusted],
] as const) {
  test(`gibt es zur Adresse schon einen Account, verbindet erst der Link an diese Adresse die Anmeldung mit ihm (Anbieter ${level})`, async ({
    page,
    newSession,
  }) => {
    const person = newPerson();
    await signUp(page, person);
    // Beim Anbieter heißt dieselbe Person anders; ihr Name in Nacho bleibt der, den sie dort angegeben hat.
    await createProviderAccount(provider, { ...person, name: "Anders Benannt" });

    const other = await newSession();
    await other.goto("/auth/login");
    await signInThrough(other, alias, provider.realm, person);
    // Dem Anbieter allein glaubt Keycloak nicht, dass der Account dieser Person gehört.
    await expectAccountExists(other);
    await linkExistingAccount(other, person);

    await expectShell(other, person);
    await expectName(other, person);

    // Verbunden ist es für die Dauer: Ein weiterer Browser kommt über den Anbieter ohne Rückfrage hinein.
    const later = await newSession();
    await later.goto("/auth/login");
    await signInThrough(later, alias, provider.realm, person);
    await expectShell(later, person);
  });
}
