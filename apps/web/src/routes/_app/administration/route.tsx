import { createFileRoute, notFound } from "@tanstack/react-router";
import { accountQueries } from "@/lib/queries/account";

// The administration of the installation (docs/specification.md 3.37). To everybody but a platform admin it does not
// exist, here as on the server.
export const Route = createFileRoute("/_app/administration")({
  beforeLoad: async ({ context }) => {
    const account = await context.queryClient.ensureQueryData(accountQueries.current());
    if (account.platformAdmin !== true) {
      throw notFound();
    }
  },
});
