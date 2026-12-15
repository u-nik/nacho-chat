import { confirmAlert } from "./support/app.ts";
import { bodyAt, messageAt, sendMessage, spaceWithTwo } from "./support/chat.ts";
import { expect, test } from "./support/fixtures.ts";
import { expectImageLoaded } from "./support/files.ts";

// A page of the local cluster's page server (dev/manifests/pages.yaml): the one host inside the cluster that the guard
// lets worker call (outbound.internalHosts in dev/values.local.yaml).
const PAGE = "http://nacho-pages.nacho.svc.cluster.local/article.html";

test("a link shows its preview to the other person without a reload, and only its author removes it", async ({
  page,
  newSession,
}) => {
  const { bensPage } = await spaceWithTwo(page, newSession);
  const annas = await sendMessage(page, `Schau mal: ${PAGE}`);
  const bens = messageAt(bensPage, 1);
  await expect(bodyAt(bensPage, 1)).toContainText(PAGE);

  // worker fetches the page; the card appears for Ben through the event, with the picture through the API.
  const card = bens.getByTestId("link-preview");
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card.getByTestId("link-preview-site")).toHaveText("Nacho Test Pages");
  await expect(card.getByTestId("link-preview-title")).toContainText("Nacho shows where a link leads");
  await expect(card.getByTestId("link-preview-title")).toHaveAttribute("href", PAGE);
  await expect(card.getByTestId("link-preview-description")).toContainText("fetches the page once");
  await expectImageLoaded(card.getByTestId("link-preview-image"));
  // Only who wrote the message can remove the preview.
  await expect(card.getByTestId("link-preview-remove")).toHaveCount(0);

  const own = annas.getByTestId("link-preview");
  await expect(own).toBeVisible();
  await own.hover();
  await own.getByTestId("link-preview-remove").click();
  await confirmAlert(page);
  await expect(annas.getByTestId("link-preview")).toHaveCount(0);
  // The card with the focused button is gone: focus is on the message's menu, not at the start of the page.
  await expect(annas.getByTestId("message-menu")).toBeFocused();
  await expect(bens.getByTestId("link-preview")).toHaveCount(0);
  await expect(bodyAt(bensPage, 1)).toContainText(PAGE);
});
