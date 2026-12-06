import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { useRef } from "react";
import { NameGate } from "@/components/account/name-gate";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { useFileDropGuard } from "@/components/files/use-file-drop-guard";
import { AccountHotkeys } from "@/components/hotkeys/account-hotkeys";
import { AppOverlays } from "@/components/hotkeys/app-overlays";
import { Area } from "@/components/layout/area";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { useVersionReload } from "@/components/layout/use-version-reload";
import { NotificationPrompt } from "@/components/notifications/notification-prompt";
import { useNotificationSetup } from "@/components/notifications/use-notification-setup";
import { SpaceRail } from "@/components/space/space-rail";
import { hasErrorCode } from "@/lib/api/errors";
import { loginSucceeded, redirectToLogin } from "@/lib/auth";
import { accountQueries } from "@/lib/queries/account";
import { loadStart } from "@/lib/queries/bootstrap";
import { spaceQueries } from "@/lib/queries/spaces";
import { useActivitySignal } from "@/lib/realtime/use-activity";
import { useRealtime } from "@/lib/realtime/use-realtime";
import { readAccountValue, readDeviceAccount, writeDeviceAccount } from "@/lib/storage";

// Welchen Space die Adresse zeigt, weiß vor der ersten Antwort nur das Gerät: Es merkt sich je Account die Kennung zum Kurznamen und den zuletzt geöffneten Space.
function shownSpaceId(slug: string | undefined, atStart: boolean): string | null {
  const accountId = readDeviceAccount();
  if (accountId === null) {
    return null;
  }
  if (slug !== undefined) {
    return readAccountValue(accountId, `space-id:${slug}`);
  }
  return atStart ? readAccountValue(accountId, "last-space") : null;
}

// Alles unterhalb dieser Route setzt eine angemeldete Person voraus.
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location, preload, matches }) => {
    try {
      const slug = matches.find((match) => match.routeId === "/_app/s/$slug")?.params.slug;
      const account = await loadStart(context.queryClient, shownSpaceId(slug, location.pathname === "/"));
      writeDeviceAccount(account.id);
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
    // Was das Grundgerüst zuerst zeigt; Spaces und Zähler hat der Start schon gebracht. Ein Fehler erscheint in dem Bereich, der die Daten braucht, nicht statt der ganzen Anwendung.
    void context.queryClient.prefetchInfiniteQuery(accountQueries.invitations());
    await context.queryClient.prefetchQuery(spaceQueries.list());
  },
  component: AppLayout,
});

function AppLayout() {
  useRealtime();
  useActivitySignal();
  useVersionReload();
  useFileDropGuard();
  useNotificationSetup();
  const account = useSignedInAccount();
  const content = useRef<HTMLDivElement>(null);
  // Vor allem anderen: Ohne Namen kann die Person in keinem Space auftreten. Die Adresse bleibt, danach geht es dort weiter.
  if (account.name === "") {
    return <NameGate account={account} />;
  }
  return (
    <AccountHotkeys>
      <div className="flex h-dvh min-w-0" data-testid="app-shell">
        <SpaceRail />
        <div className="flex min-w-0 flex-1 flex-col">
          <ConnectionBanner />
          <NotificationPrompt next={content} />
          {/* In einem schmalen Fenster steht die Seitenleiste eines Space über dem Inhalt statt daneben. */}
          <div ref={content} className="flex min-h-0 flex-1 flex-col md:flex-row">
            <Outlet />
          </div>
        </div>
      </div>
      <Area fallback={() => null}>
        <AppOverlays />
      </Area>
    </AccountHotkeys>
  );
}
