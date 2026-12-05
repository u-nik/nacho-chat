import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { NameGate } from "@/components/account/name-gate";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { useVersionReload } from "@/components/layout/use-version-reload";
import { SpaceRail } from "@/components/space/space-rail";
import { hasErrorCode } from "@/lib/api/errors";
import { loginSucceeded, redirectToLogin } from "@/lib/auth";
import { accountQueries } from "@/lib/queries/account";
import { spaceQueries } from "@/lib/queries/spaces";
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
  loader: async ({ context }) => {
    // Was das Grundgerüst zuerst zeigt. Ein Fehler erscheint in dem Bereich, der die Daten braucht, nicht statt der ganzen Anwendung.
    void context.queryClient.prefetchInfiniteQuery(accountQueries.invitations());
    await context.queryClient.prefetchQuery(spaceQueries.list());
  },
  component: AppLayout,
});

function AppLayout() {
  useRealtime();
  useVersionReload();
  const account = useSignedInAccount();
  // Vor allem anderen: Ohne Namen kann die Person in keinem Space auftreten. Die Adresse bleibt, danach geht es dort weiter.
  if (account.name === "") {
    return <NameGate account={account} />;
  }
  return (
    <div className="flex h-dvh min-w-0" data-testid="app-shell">
      <SpaceRail />
      <div className="flex min-w-0 flex-1 flex-col">
        <ConnectionBanner />
        {/* In einem schmalen Fenster steht die Seitenleiste eines Space über dem Inhalt statt daneben. */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
