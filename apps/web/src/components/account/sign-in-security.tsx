import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { publicConfig } from "@/lib/public-config";
import { accountQueries } from "@/lib/queries/account";
import { useLocale, useMessages } from "@/messages";
import type { Passkey } from "@/types";
import { EmailChangeForm } from "./email-change-form";
import { OneTimeCodesForm } from "./one-time-codes-form";
import { PasskeysRow } from "./passkeys-row";
import { PasswordChangeForm } from "./password-change-form";
import { ProviderRow } from "./provider-row";
import { SecondFactorChangeForm } from "./second-factor-change-form";
import { SecurityRow } from "./security-row";
import { useOneTimeCodeProposal } from "./use-one-time-code-proposal";
import { useSignedInAccount } from "./use-signed-in-account";

type SecurityDialog = "email" | "password" | "setup" | "renew" | "off";

// Where Nacho signs people in itself (docs/specification.md 5.3): the address, the password, the one-time codes, the
// passkeys and the recovery codes, each with what changes it.
export function SignInSecurity() {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.profile.security;
  const account = useSignedInAccount();
  const security = useQuery(accountQueries.security());
  const [dialog, setDialog] = useState<SecurityDialog | null>(null);
  const proposal = useOneTimeCodeProposal(() => setDialog("setup"));
  // Turning one-time codes on or off swaps the buttons of the row: focus goes to the row's buttons after the dialog.
  const codesRow = useRef<HTMLLIElement>(null);

  // A failed reload in the background keeps what is shown, and the dialogs open on it.
  if (security.data === undefined) {
    if (security.isError) {
      return <ErrorPanel error={security.error} onRetry={() => void security.refetch()} />;
    }
    return (
      <p role="status" className="text-muted" data-testid="security-pending">
        {texts.loading}
      </p>
    );
  }
  const { password, oneTimeCodes, providers } = security.data;
  // While a new release rolls out, the server before it may answer: it knows no passkeys and has the number of recovery
  // codes with the one-time codes.
  const passkeys: Passkey[] | undefined = security.data.passkeys;
  const hasPasskeys = passkeys !== undefined && passkeys.length > 0;
  const recoveryCodesLeft: number =
    (security.data.recoveryCodesLeft as number | undefined) ?? oneTimeCodes?.recoveryCodesLeft ?? 0;
  // Where people sign in with no password, an old one confirms nothing: a fresh sign-in does.
  const hasPassword = password !== null && publicConfig.passwordSignIn;
  const opened = (name: SecurityDialog) => (open: boolean) => setDialog(open ? name : null);
  const close = () => setDialog(null);
  return (
    <>
      <ul
        className="flex flex-col divide-y divide-border rounded-surface border border-border"
        data-testid="sign-in-security"
      >
        <SecurityRow
          title={texts.email}
          testId="security-email"
          actions={
            <Button variant="secondary" onClick={() => setDialog("email")} data-testid="email-change">
              {texts.changeEmail.button}
            </Button>
          }
        >
          <p className="break-all" data-testid="profile-email">
            {account.email}
          </p>
        </SecurityRow>
        {publicConfig.passwordSignIn && (
          <>
            <SecurityRow
              title={texts.password}
              testId="security-password"
              actions={
                <Button variant="secondary" onClick={() => setDialog("password")} data-testid="password-change">
                  {texts.changePassword.button}
                </Button>
              }
            >
              <p>
                {password === null
                  ? texts.noPassword
                  : texts.passwordChanged({ date: formatDate(locale, password.changedAt) })}
              </p>
            </SecurityRow>
            <SecurityRow
              ref={codesRow}
              title={texts.oneTimeCodes}
              testId="security-one-time-codes"
              actions={
                oneTimeCodes === null ? (
                  <Button
                    variant="secondary"
                    onClick={proposal.propose}
                    disabled={proposal.busy}
                    aria-busy={proposal.busy}
                    data-testid="one-time-codes-setup"
                  >
                    {texts.setup.button}
                  </Button>
                ) : (
                  <Button variant="secondary" onClick={() => setDialog("off")} data-testid="one-time-codes-off">
                    {texts.off.button}
                  </Button>
                )
              }
            >
              <p data-testid="one-time-codes-state" data-state={oneTimeCodes === null ? "off" : "on"}>
                {oneTimeCodes !== null
                  ? texts.codesOn({ date: formatDate(locale, oneTimeCodes.since) })
                  : hasPasskeys
                    ? texts.codesOffWithPasskeys
                    : texts.codesOff}
              </p>
            </SecurityRow>
            {passkeys !== undefined && (
              <PasskeysRow passkeys={passkeys} hasOneTimeCodes={oneTimeCodes !== null} hasPassword={hasPassword} />
            )}
            {(oneTimeCodes !== null || hasPasskeys) && (
              <SecurityRow
                title={texts.recovery.list}
                testId="security-recovery-codes"
                actions={
                  <Button variant="secondary" onClick={() => setDialog("renew")} data-testid="recovery-codes-renew">
                    {texts.recovery.renew}
                  </Button>
                }
              >
                <p data-testid="recovery-codes-state">{texts.recovery.left({ count: recoveryCodesLeft })}</p>
              </SecurityRow>
            )}
          </>
        )}
        {publicConfig.providers.map((provider) => (
          <ProviderRow
            key={provider.id}
            provider={provider}
            linkedSince={providers.find((linked) => linked.provider === provider.id)?.since ?? null}
            hasPassword={hasPassword}
          />
        ))}
      </ul>
      <FormDialog
        open={dialog === "email"}
        onOpenChange={opened("email")}
        title={texts.changeEmail.title}
        description={texts.changeEmail.text}
        size="md"
        testId="email-change-dialog"
      >
        <EmailChangeForm hasPassword={hasPassword} />
      </FormDialog>
      <FormDialog
        open={dialog === "password"}
        onOpenChange={opened("password")}
        title={texts.changePassword.title}
        description={
          publicConfig.connectedApplications ? texts.changePassword.textWithApplications : texts.changePassword.text
        }
        size="md"
        testId="password-change-dialog"
      >
        <PasswordChangeForm hasPassword={hasPassword} />
      </FormDialog>
      <FormDialog
        open={dialog === "setup"}
        onOpenChange={opened("setup")}
        title={texts.setup.title}
        description={hasPasskeys ? texts.setup.textWithPasskeys : texts.setup.text}
        size="xl"
        testId="one-time-codes-dialog"
        fallbackFocus={() => codesRow.current}
      >
        {proposal.setup !== null && (
          <OneTimeCodesForm
            key={proposal.setup.setupToken}
            setup={proposal.setup}
            hasPassword={hasPassword}
            onRestart={proposal.propose}
            restarting={proposal.busy}
            onDone={close}
          />
        )}
      </FormDialog>
      <FormDialog
        open={dialog === "renew"}
        onOpenChange={opened("renew")}
        title={texts.recovery.renewTitle}
        description={texts.recovery.renewText}
        size="xl"
        testId="recovery-codes-dialog"
      >
        <SecondFactorChangeForm change="renew" hasPassword={hasPassword} onDone={close} />
      </FormDialog>
      <FormDialog
        open={dialog === "off"}
        onOpenChange={opened("off")}
        title={texts.off.title}
        description={hasPasskeys ? texts.off.textWithPasskeys : texts.off.text}
        size="md"
        testId="one-time-codes-off-dialog"
        fallbackFocus={() => codesRow.current}
      >
        <SecondFactorChangeForm change="off" hasPassword={hasPassword} onDone={close} />
      </FormDialog>
    </>
  );
}
