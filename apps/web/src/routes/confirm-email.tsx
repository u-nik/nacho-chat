import { createFileRoute } from "@tanstack/react-router";
import { EmailConfirmationPage } from "@/components/sign-in/email-confirmation-page";

// The new address of an account through the link from an email (docs/specification.md 5.3).
export const Route = createFileRoute("/confirm-email")({
  component: EmailConfirmationPage,
});
