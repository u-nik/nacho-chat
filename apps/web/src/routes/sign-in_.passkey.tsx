import { createFileRoute } from "@tanstack/react-router";
import { CenteredPage } from "@/components/layout/centered-page";
import { PasskeyForm } from "@/components/sign-in/passkey-form";
import * as z from "@/lib/schema";
import { localReturnTo, STEP_FACTORS } from "@/lib/sign-in";
import { useMessages } from "@/messages";

const searchSchema = z.object({
  returnTo: z.string().max(2000).optional().catch(undefined),
  factors: z.enum(STEP_FACTORS).catch("passkey"),
});

export const Route = createFileRoute("/sign-in_/passkey")({
  validateSearch: searchSchema,
  component: SignInPasskey,
});

// The second step of a sign-in with a passkey (docs/specification.md 5.3).
function SignInPasskey() {
  const texts = useMessages().signIn.passkey;
  const { returnTo, factors } = Route.useSearch();
  return (
    <CenteredPage title={texts.title} testId="sign-in-passkey-page">
      <PasskeyForm factors={factors} returnTo={localReturnTo(returnTo)} />
    </CenteredPage>
  );
}
