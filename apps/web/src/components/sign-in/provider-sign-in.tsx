import { buttonVariants } from "@/components/ui/button";
import { loginHref } from "@/lib/auth";
import { useMessages } from "@/messages";

interface ProviderSignInProps {
  returnTo: string | undefined;
  intent?: "login" | "register";
}

// Where Keycloak signs people in, the pages of the built-in sign-in lead there instead (docs/specification.md 5.3).
export function ProviderSignIn({ returnTo, intent = "login" }: ProviderSignInProps) {
  const texts = useMessages().signIn;
  return (
    <div>
      <a href={loginHref(returnTo ?? "/", intent)} className={buttonVariants()} data-testid="provider-sign-in">
        {intent === "register" ? texts.register : texts.submit}
      </a>
    </div>
  );
}
