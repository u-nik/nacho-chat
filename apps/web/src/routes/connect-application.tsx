import { createFileRoute } from "@tanstack/react-router";
import { ConnectApplicationPage } from "@/components/applications/connect-application-page";
import { CONNECT_ENDINGS, CONNECT_PROBLEMS } from "@/lib/connect-application";
import * as z from "@/lib/schema";

const searchSchema = z.object({
  // What an application asks for, checked and sealed by api.
  request: z.string().max(4000).optional().catch(undefined),
  // The same before the person signed in: api goes on with it.
  continue: z.string().max(4000).optional().catch(undefined),
  problem: z
    .enum([...CONNECT_ENDINGS, ...CONNECT_PROBLEMS])
    .optional()
    .catch(undefined),
  // What the person had chosen when api led back here: the IDs of the Spaces, and writing.
  spaces: z.string().max(4000).optional().catch(undefined),
  write: z.literal(true).optional().catch(undefined),
});

export const Route = createFileRoute("/connect-application")({
  validateSearch: searchSchema,
  component: ConnectApplication,
});

// Where api leads the browser when an application wants to act in Nacho as the person (docs/specification.md 3.30).
function ConnectApplication() {
  const search = Route.useSearch();
  return <ConnectApplicationPage {...search} />;
}
