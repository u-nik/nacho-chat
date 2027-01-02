import { buttonVariants } from "@/components/ui/button";
import { providerLoginHref } from "@/lib/auth";
import { publicConfig } from "@/lib/public-config";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";

interface ProviderButtonsProps {
  returnTo: string | undefined;
  // Under a form of the password: a line says that the providers are another way.
  divided: boolean;
  // Only these providers, by ID, such as the ones linked to an account; otherwise all of the installation.
  only?: readonly string[];
  // Before the browser leaves for a provider.
  onLeave?: () => void;
}

// The providers of the built-in sign-in as links: the page's policy lets forms post only to its own origin (spec 5.3).
export function ProviderButtons({ returnTo, divided, only, onLeave }: ProviderButtonsProps) {
  const texts = useMessages().signIn.providers;
  const providers = publicConfig.providers.filter((provider) => only?.includes(provider.id) ?? true);
  if (providers.length === 0) {
    return null;
  }
  return (
    <div className="flex flex-col gap-3" data-testid="provider-buttons">
      {divided && <p className="text-caption text-muted">{texts.or}</p>}
      {providers.map((provider) => (
        <a
          key={provider.id}
          href={providerLoginHref(provider.id, returnTo)}
          onClick={onLeave}
          className={cn(buttonVariants({ variant: "secondary" }), "h-auto min-h-10 whitespace-normal py-2 text-center")}
          data-testid={`provider-${provider.id}`}
        >
          {texts.continueWith({ name: provider.name })}
        </a>
      ))}
    </div>
  );
}
