import { adminAccess, removeLeftovers } from "./keycloak-admin.ts";

// Before the first test: whatever an aborted run left in Keycloak more than an hour ago disappears from the sign-in
// page.
export default async function globalSetup(): Promise<void> {
  if (adminAccess) {
    await removeLeftovers();
  }
}
