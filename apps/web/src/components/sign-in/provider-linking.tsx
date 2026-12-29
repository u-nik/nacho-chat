import { Notice } from "@/components/layout/notice";
import { publicConfig } from "@/lib/public-config";
import type { ProviderLinking as Linking } from "@/lib/sign-in";
import { providerName } from "@/lib/sign-in";
import { useMessages } from "@/messages";

interface ProviderLinkingProps {
  provider: string;
  linking: Linking;
  email: string;
}

// Why a sign-in at a provider did not sign in yet: a link or the password links it (docs/specification.md 5.3).
export function ProviderLinking({ provider, linking, email }: ProviderLinkingProps) {
  const texts = useMessages().signIn.providers.linking;
  const name = providerName(publicConfig.providers, provider);
  return (
    <Notice role="status" testId="sign-in-linking">
      <p data-linking={linking}>
        {linking === "account" && !publicConfig.passwordSignIn
          ? texts.accountLinkOnly({ name, email })
          : texts[linking]({ name, email })}
      </p>
    </Notice>
  );
}
