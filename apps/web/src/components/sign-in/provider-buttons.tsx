import { buttonVariants } from "@/components/ui/button";
import { providerLoginHref } from "@/lib/auth";
import { publicConfig } from "@/lib/public-config";
import { useMessages } from "@/messages";

interface ProviderButtonsProps {
  returnTo: string | undefined;
  // Under a form of the password: a line says that the providers are another way.
  divided: boolean;
}

// The providers of the built-in sign-in as links: the page's policy lets forms post only to its own origin (spec 5.3).
export function ProviderButtons({ returnTo, divided }: ProviderButtonsProps) {
  const texts = useMessages().signIn.providers;
  if (publicConfig.providers.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-col gap-3" data-testid="provider-buttons">
      {divided && <p className="text-caption text-muted">{texts.or}</p>}
      {publicConfig.providers.map((provider) => (
        <a
          key={provider.id}
          href={providerLoginHref(provider.id, returnTo)}
          className={buttonVariants({ variant: "secondary" })}
          data-testid={`provider-${provider.id}`}
        >
          {texts.continueWith(provider.name)}
        </a>
      ))}
    </div>
  );
}
