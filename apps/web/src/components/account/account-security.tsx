import { ExternalLink } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { publicConfig } from "@/lib/public-config";
import { useMessages } from "@/messages";
import { useSignedInAccount } from "./use-signed-in-account";

// Where Keycloak signs people in, it holds the email address, password and second factors, and a link leads to its
// account pages from here.
export function AccountSecurity() {
  const messages = useMessages();
  const account = useSignedInAccount();
  const texts = messages.profile.security;
  return (
    <div className="flex flex-col gap-4">
      <dl className="flex flex-col gap-1">
        <dt className="text-label">{texts.email}</dt>
        <dd className="text-muted" data-testid="profile-email">
          {account.email}
        </dd>
      </dl>
      {publicConfig.accountConsoleUrl !== undefined && (
        <div>
          <a
            href={publicConfig.accountConsoleUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: "secondary" })}
            data-testid="account-console-link"
          >
            <ExternalLink aria-hidden="true" />
            {texts.link}
            <span className="sr-only">{texts.newTab}</span>
          </a>
        </div>
      )}
    </div>
  );
}
