import { createFileRoute } from "@tanstack/react-router";
import { IdentityConfirmationPage } from "@/components/sign-in/identity-confirmation-page";

// The link of a sign-in at an identity provider (docs/specification.md 5.3).
export const Route = createFileRoute("/confirm-identity")({
  component: IdentityConfirmationPage,
});
