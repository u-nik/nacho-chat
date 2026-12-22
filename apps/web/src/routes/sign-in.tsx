import { createFileRoute } from "@tanstack/react-router";
import { CenteredPage } from "@/components/layout/centered-page";
import { ProviderButtons } from "@/components/sign-in/provider-buttons";
import { ProviderLinking } from "@/components/sign-in/provider-linking";
import { ProviderSignIn } from "@/components/sign-in/provider-sign-in";
import { SignInForm } from "@/components/sign-in/sign-in-form";
import { publicConfig } from "@/lib/public-config";
import * as z from "@/lib/schema";
import { localReturnTo, PROVIDER_LINKINGS } from "@/lib/sign-in";
import { useMessages } from "@/messages";

const searchSchema = z.object({
  // The page that wanted the sign-in; only a page of this application counts.
  returnTo: z.string().max(2000).optional().catch(undefined),
  // The address an invitation went to (apps/server/internal/auth/handlers.go, toPage).
  email: z.string().max(255).optional().catch(undefined),
  // Set after a new password: the page says that it is saved.
  done: z.literal("reset").optional().catch(undefined),
  // Set after a sign-in at a provider that did not sign in: the provider and what it came to (ProviderLinking).
  provider: z.string().max(32).optional().catch(undefined),
  linking: z.enum(PROVIDER_LINKINGS).optional().catch(undefined),
});

export const Route = createFileRoute("/sign-in")({
  validateSearch: searchSchema,
  component: SignIn,
});

// The sign-in of an installation that signs people in itself (docs/specification.md 5.3).
function SignIn() {
  const texts = useMessages().signIn;
  const { returnTo, email, done, provider, linking } = Route.useSearch();
  const target = localReturnTo(returnTo);
  return (
    <CenteredPage title={texts.title} testId="sign-in">
      {publicConfig.builtInSignIn ? (
        <>
          {done === "reset" && (
            <p role="status" data-testid="sign-in-password-set">
              {texts.passwordSet}
            </p>
          )}
          {provider !== undefined && linking !== undefined && (
            <ProviderLinking provider={provider} linking={linking} email={email ?? ""} />
          )}
          {publicConfig.passwordSignIn && <SignInForm email={email ?? ""} returnTo={target} />}
          <ProviderButtons returnTo={target} divided={publicConfig.passwordSignIn} />
        </>
      ) : (
        <ProviderSignIn returnTo={target} />
      )}
    </CenteredPage>
  );
}
