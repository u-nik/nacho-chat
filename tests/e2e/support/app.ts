import { expect, type Page } from "@playwright/test";
import type { Person } from "./keycloak.ts";

/** Die Startseite der angemeldeten Person, mit stehender Echtzeit-Verbindung. */
export async function expectHome(page: Page, person: Person): Promise<void> {
  await expect(page.getByTestId("home")).toBeVisible();
  await expect(page.getByTestId("account-email")).toHaveAttribute("data-email", person.email);
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "open");
}
