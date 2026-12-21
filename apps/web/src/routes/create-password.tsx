import { createFileRoute } from "@tanstack/react-router";
import { PasswordLinkPage } from "@/components/sign-in/password-link-page";

// The first password through the link from an email: at registration, or for an account somebody else created
// (docs/specification.md 5.3).
export const Route = createFileRoute("/create-password")({
  component: CreatePassword,
});

function CreatePassword() {
  return <PasswordLinkPage reset={false} />;
}
