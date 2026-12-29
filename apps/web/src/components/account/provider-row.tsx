import { useRef, useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { Button } from "@/components/ui/button";
import { inDesktopApp } from "@/lib/desktop";
import { formatDate } from "@/lib/format";
import { publicConfig } from "@/lib/public-config";
import { useLocale, useMessages } from "@/messages";
import { ProviderChangeForm } from "./provider-change-form";
import { SecurityRow } from "./security-row";

interface ProviderRowProps {
  provider: { id: string; name: string };
  // Since when the account is linked to the provider; null if it is not.
  linkedSince: string | null;
  hasPassword: boolean;
}

// A provider of the installation in the settings, with what links or unlinks it (docs/specification.md 5.3).
export function ProviderRow({ provider, linkedSince, hasPassword }: ProviderRowProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.profile.security.providers;
  const [dialog, setDialog] = useState<"link" | "unlink" | null>(null);
  const row = useRef<HTMLLIElement>(null);
  const change = linkedSince === null ? "link" : "unlink";
  // The app opens a provider's pages in the browser, whose cookies are not the app's: linking ends there.
  const linkHere = change === "unlink" || !inDesktopApp();
  const unlinkText = publicConfig.connectedApplications ? texts.unlink.textWithApplications : texts.unlink.text;
  return (
    <>
      <SecurityRow
        ref={row}
        title={provider.name}
        testId={`security-provider-${provider.id}`}
        actions={
          linkHere && (
            <Button
              variant="secondary"
              onClick={() => setDialog(change)}
              data-testid={`provider-${change}-${provider.id}`}
            >
              {change === "link" ? texts.link.button : texts.unlink.button}
            </Button>
          )
        }
      >
        <p data-testid={`provider-state-${provider.id}`} data-state={linkedSince === null ? "off" : "on"}>
          {linkedSince !== null
            ? texts.linkedSince({ date: formatDate(locale, linkedSince) })
            : linkHere
              ? texts.notLinked
              : texts.linkInBrowser}
        </p>
      </SecurityRow>
      <FormDialog
        open={dialog !== null}
        onOpenChange={(open) => setDialog(open ? change : null)}
        title={
          change === "link" ? texts.link.title({ name: provider.name }) : texts.unlink.title({ name: provider.name })
        }
        description={change === "link" ? texts.link.text({ name: provider.name }) : unlinkText({ name: provider.name })}
        size="md"
        testId={`provider-${change}-dialog`}
        fallbackFocus={() => row.current}
      >
        <ProviderChangeForm change={change} provider={provider} hasPassword={hasPassword} />
      </FormDialog>
    </>
  );
}
