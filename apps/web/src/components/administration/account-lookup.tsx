import { Search } from "lucide-react";
import { FormField } from "@/components/form/form-field";
import { ErrorNote } from "@/components/layout/error-note";
import { Fact } from "@/components/layout/fact";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EMAIL_MAX_LENGTH } from "@/constants/limits";
import { formatMoment } from "@/lib/format";
import { useLocale, useMessages } from "@/messages";
import { useAccountLookup } from "./use-account-lookup";

// Whether there is an account with an email address, for a request for help: when it last signed in and in how many
// Spaces it is, never in which.
export function AccountLookup() {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.administration.account;
  const { email, setEmail, submit, busy, fieldError, error, found } = useAccountLookup();
  // What is missing is an address.
  const fieldTexts = { ...messages.fieldErrors, required: texts.invalid, invalid: texts.invalid };
  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4" data-testid="account-lookup-form">
        <FormField
          label={texts.label}
          error={fieldError === null ? null : fieldTexts[fieldError]}
          errorCode={fieldError}
          testId="account-lookup-email"
        >
          {(control) => (
            <Input
              {...control}
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder={texts.placeholder}
              maxLength={EMAIL_MAX_LENGTH}
              // Another person's address: the browser neither offers nor keeps one.
              autoComplete="off"
              className="max-w-sm"
              data-testid="account-lookup-email"
            />
          )}
        </FormField>
        <div>
          <Button
            type="submit"
            variant="secondary"
            disabled={busy}
            aria-busy={busy}
            data-testid="account-lookup-submit"
          >
            <Search aria-hidden="true" />
            {busy ? texts.finding : texts.find}
          </Button>
        </div>
      </form>
      {/* The route itself is not there for whoever is no platform admin any more: that says nothing about the address. */}
      {error !== null && (
        <ErrorNote error={error} testId="account-lookup-error" overrides={{ not_found: texts.unavailable }} />
      )}
      <div role="status">
        {found !== null && (
          <div
            className="flex flex-col gap-3 rounded-surface border border-border p-4"
            data-testid="account-lookup-result"
            data-exists={found.account.exists}
          >
            <p className="text-label wrap-anywhere">
              {found.account.exists ? texts.found({ email: found.email }) : texts.none({ email: found.email })}
            </p>
            {found.account.exists && (
              <dl className="grid gap-4 sm:grid-cols-2">
                <Fact term={texts.lastSignedIn} testId="account-lookup-signed-in">
                  {found.account.lastSignedInAt === null
                    ? texts.signInUnknown
                    : formatMoment(locale, found.account.lastSignedInAt)}
                </Fact>
                <Fact term={texts.spaces} testId="account-lookup-spaces">
                  {found.account.spaces}
                </Fact>
              </dl>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
