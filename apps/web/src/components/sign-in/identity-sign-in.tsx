import { Link } from "@tanstack/react-router";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Input } from "@/components/ui/input";
import { CONFIRM_IDENTITY_PATH } from "@/constants/sign-in";
import { useMessages } from "@/messages";
import { ProviderButtons } from "./provider-buttons";
import type { IdentityLookup } from "./use-identity-confirmation";
import { keepIdentityLinkSecret } from "./use-identity-link-secret";
import { useIdentitySignIn } from "./use-identity-sign-in";

interface IdentitySignInProps {
  secret: string;
  link: IdentityLookup;
  onSignedIn: () => void;
  refreshing: boolean;
}

// The ways into the account of a link, in a browser in which its sign-in did not begin (docs/specification.md 5.3): the
// password on this page, or a provider that is linked already, which leads back here.
export function IdentitySignIn({ secret, link, onSignedIn, refreshing }: IdentitySignInProps) {
  const { password, providers } = link.signIn;
  return (
    <div className="flex flex-col gap-4" data-testid="confirm-identity-sign-in">
      {password && <PasswordForm email={link.email} onSignedIn={onSignedIn} refreshing={refreshing} />}
      {providers.length > 0 && (
        <ProviderButtons
          only={providers}
          returnTo={CONFIRM_IDENTITY_PATH}
          divided={password}
          onLeave={() => keepIdentityLinkSecret(secret)}
        />
      )}
    </div>
  );
}

interface PasswordFormProps {
  email: string;
  onSignedIn: () => void;
  refreshing: boolean;
}

function PasswordForm({ email, onSignedIn, refreshing }: PasswordFormProps) {
  const messages = useMessages();
  const texts = messages.signIn;
  const form = useIdentitySignIn(email, onSignedIn);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={form.submit}
      noValidate
      data-testid="confirm-identity-password-form"
    >
      {/* Password managers find the password under the address. */}
      <input type="email" name="email" autoComplete="username" value={email} readOnly hidden />
      <FormField
        label={texts.password}
        error={form.passwordError === null ? null : messages.fieldErrors[form.passwordError]}
        errorCode={form.passwordError}
        testId="confirm-identity-password"
      >
        {(control) => (
          <Input
            {...control}
            type="password"
            name="password"
            autoComplete="current-password"
            value={form.password}
            onChange={(event) => form.setPassword(event.target.value)}
            data-testid="confirm-identity-password"
          />
        )}
      </FormField>
      {form.error !== null && (
        <ErrorNote
          error={form.error}
          testId="confirm-identity-password-error"
          overrides={{ invalid_credentials: texts.refused }}
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SubmitButton
          busy={form.busy || refreshing}
          label={texts.submit}
          busyLabel={texts.submitting}
          data-testid="confirm-identity-password-submit"
        />
        <Link
          to="/forgot-password"
          search={{ email }}
          className="rounded-control underline underline-offset-2 hover:text-muted"
          data-testid="confirm-identity-forgot"
        >
          {texts.forgot}
        </Link>
      </div>
    </form>
  );
}
