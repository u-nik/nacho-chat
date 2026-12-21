import { createFileRoute } from "@tanstack/react-router";
import { CenteredPage } from "@/components/layout/centered-page";
import { CodeForm } from "@/components/sign-in/code-form";
import * as z from "@/lib/schema";
import { localReturnTo } from "@/lib/sign-in";
import { useMessages } from "@/messages";

const searchSchema = z.object({
  returnTo: z.string().max(2000).optional().catch(undefined),
});

export const Route = createFileRoute("/sign-in_/code")({
  validateSearch: searchSchema,
  component: SignInCode,
});

// The second step of a sign-in with one-time codes (docs/specification.md 5.3).
function SignInCode() {
  const texts = useMessages().signIn.code;
  const { returnTo } = Route.useSearch();
  return (
    <CenteredPage title={texts.title} testId="sign-in-code-page">
      <CodeForm returnTo={localReturnTo(returnTo)} />
    </CenteredPage>
  );
}
