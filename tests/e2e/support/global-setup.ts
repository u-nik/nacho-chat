import { adminAccess, removeLeftovers } from "./keycloak-admin.ts";

// Vor dem ersten Test: Was ein abgebrochener Lauf vor über einer Stunde in Keycloak stehen ließ, verschwindet von der Anmeldeseite.
export default async function globalSetup(): Promise<void> {
  if (adminAccess) {
    await removeLeftovers();
  }
}
