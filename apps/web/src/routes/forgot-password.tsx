import { createFileRoute } from "@tanstack/react-router";
import { CenteredPage } from "@/components/layout/centered-page";
import { ForgotPasswordForm } from "@/components/sign-in/forgot-password-form";
import * as z from "@/lib/schema";
import { useMessages } from "@/messages";

const searchSchema = z.object({
  email: z.string().max(255).optional().catch(undefined),
});

export const Route = createFileRoute("/forgot-password")({
  validateSearch: searchSchema,
  component: ForgotPassword,
});

// The way to a new password (docs/specification.md 5.3).
function ForgotPassword() {
  const texts = useMessages().signIn.forgotPage;
  const { email } = Route.useSearch();
  return (
    <CenteredPage title={texts.title} testId="forgot-password">
      <ForgotPasswordForm email={email ?? ""} />
    </CenteredPage>
  );
}
