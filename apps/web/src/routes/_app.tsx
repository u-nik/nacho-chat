import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { useVersionReload } from "@/components/layout/use-version-reload";
import { hasErrorCode } from "@/lib/api/errors";
import { loginSucceeded, redirectToLogin } from "@/lib/auth";
import { accountQueries } from "@/lib/queries/account";
import { useRealtime } from "@/lib/realtime/use-realtime";

// Alles unterhalb dieser Route setzt eine angemeldete Person voraus.
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location, preload }) => {
    try {
      await context.queryClient.ensureQueryData(accountQueries.current());
    } catch (error) {
      // Vorladen beim Überfahren eines Links darf niemanden zur Anmeldung schicken.
      if (preload || !hasErrorCode(error, "unauthenticated")) {
        throw error;
      }
      if (redirectToLogin(location.href)) {
        // Der Browser verlässt die Seite; bis dahin bleibt die Navigation stehen.
        await new Promise<never>(() => {});
      }
      throw redirect({ to: "/login-failed", search: { reason: "incomplete" } });
    }
    loginSucceeded();
  },
  component: AppLayout,
});

function AppLayout() {
  useRealtime();
  useVersionReload();
  return <Outlet />;
}
