import { createFileRoute } from "@tanstack/react-router";
import { PasswordLinkPage } from "@/components/sign-in/password-link-page";

// A new password through the link from an email (docs/specification.md 5.3).
export const Route = createFileRoute("/reset-password")({
  component: ResetPassword,
});

function ResetPassword() {
  return <PasswordLinkPage reset={true} />;
}
