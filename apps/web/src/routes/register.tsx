import { createFileRoute } from "@tanstack/react-router";
import { CenteredPage } from "@/components/layout/centered-page";
import { ProviderSignIn } from "@/components/sign-in/provider-sign-in";
import { RegistrationForm } from "@/components/sign-in/registration-form";
import { publicConfig } from "@/lib/public-config";
import * as z from "@/lib/schema";
import { localReturnTo } from "@/lib/sign-in";
import { useMessages } from "@/messages";

const searchSchema = z.object({
  returnTo: z.string().max(2000).optional().catch(undefined),
  // The address an invitation went to (apps/server/internal/auth/handlers.go, toPage).
  email: z.string().max(255).optional().catch(undefined),
});

export const Route = createFileRoute("/register")({
  validateSearch: searchSchema,
  component: Register,
});

// The registration of an installation that signs people in itself (docs/specification.md 5.3).
function Register() {
  const texts = useMessages().signIn.registration;
  const { returnTo, email } = Route.useSearch();
  const target = localReturnTo(returnTo);
  return (
    <CenteredPage title={texts.title} testId="register">
      {publicConfig.builtInSignIn ? (
        <RegistrationForm email={email ?? ""} returnTo={target} />
      ) : (
        <ProviderSignIn returnTo={target} intent="register" />
      )}
    </CenteredPage>
  );
}
