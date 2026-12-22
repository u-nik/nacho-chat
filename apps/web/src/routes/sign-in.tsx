import { createFileRoute } from "@tanstack/react-router";
import { CenteredPage } from "@/components/layout/centered-page";
import { ProviderSignIn } from "@/components/sign-in/provider-sign-in";
import { SignInForm } from "@/components/sign-in/sign-in-form";
import { publicConfig } from "@/lib/public-config";
import * as z from "@/lib/schema";
import { localReturnTo } from "@/lib/sign-in";
import { useMessages } from "@/messages";

const searchSchema = z.object({
  // The page that wanted the sign-in; only a page of this application counts.
  returnTo: z.string().max(2000).optional().catch(undefined),
  // The address an invitation went to (apps/server/internal/auth/handlers.go, toPage).
  email: z.string().max(255).optional().catch(undefined),
  // Set after a new password: the page says that it is saved.
  done: z.literal("reset").optional().catch(undefined),
});

export const Route = createFileRoute("/sign-in")({
  validateSearch: searchSchema,
  component: SignIn,
});

// The sign-in of an installation that signs people in itself (docs/specification.md 5.3).
function SignIn() {
  const texts = useMessages().signIn;
  const { returnTo, email, done } = Route.useSearch();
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
          <SignInForm email={email ?? ""} returnTo={target} />
        </>
      ) : (
        <ProviderSignIn returnTo={target} />
      )}
    </CenteredPage>
  );
}
