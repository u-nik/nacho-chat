import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { NameGate } from "@/components/account/name-gate";
import { useAccountClock } from "@/components/account/use-account-clock";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { CallHost } from "@/components/call/call-host";
import { useWatchDrafts } from "@/components/drafts/use-draft-sync";
import { AnimatedEmojiSettingProvider } from "@/components/emoji/animated-emoji-setting-provider";
import { useFileDropGuard } from "@/components/files/use-file-drop-guard";
import { AccountHotkeys } from "@/components/hotkeys/account-hotkeys";
import { AppOverlays } from "@/components/hotkeys/app-overlays";
import { Area } from "@/components/layout/area";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { PANEL_FRAME } from "@/components/layout/frame";
import { NavigationContext } from "@/components/layout/navigation";
import { NavigationDrawer } from "@/components/layout/navigation-drawer";
import { useAppearance } from "@/components/layout/use-appearance";
import { useLayerHistory } from "@/components/layout/use-layer-history";
import { useVersionReload } from "@/components/layout/use-version-reload";
import { useVisualViewport } from "@/components/layout/use-visual-viewport";
import { useWideLayout } from "@/components/layout/use-wide-layout";
import { useWindowClosed } from "@/components/layout/use-window-closed";
import { NotificationPrompt } from "@/components/notifications/notification-prompt";
import { useAppBadge } from "@/components/notifications/use-app-badge";
import { useNotificationSetup } from "@/components/notifications/use-notification-setup";
import { SpaceRail } from "@/components/space/space-rail";
import { hasErrorCode } from "@/lib/api/errors";
import { loginSucceeded, redirectToLogin } from "@/lib/auth";
import { showAppBadge } from "@/lib/browser-notifications";
import { COMPOSER_SETTING } from "@/lib/composer";
import { ANIMATED_EMOJI_SETTING } from "@/lib/custom-emoji";
import { closeOverlay } from "@/lib/overlays";
import { accountQueries } from "@/lib/queries/account";
import { loadStart } from "@/lib/queries/bootstrap";
import { clientSettingQueries } from "@/lib/queries/client-settings";
import { useSessionEnd } from "@/lib/queries/session";
import { spaceQueries } from "@/lib/queries/spaces";
import { useActivitySignal } from "@/lib/realtime/use-activity";
import { useRealtime } from "@/lib/realtime/use-realtime";
import { readAccountValue, readDeviceAccount, writeDeviceAccount } from "@/lib/storage";
import { cn } from "@/lib/utils";
import { showMessages, startMessages } from "@/messages";

// Before the first response, only the device knows which Space the URL shows: it remembers, per account, the ID for
// each slug and the last opened Space.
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

// Everything below this route requires a signed-in person.
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location, preload, matches }) => {
    let locale: string;
    try {
      const slug = matches.find((match) => match.routeId === "/_app/s/$slug")?.params.slug;
      const before = readDeviceAccount();
      const account = await loadStart(context.queryClient, shownSpaceId(slug, location.pathname === "/"));
      if (before !== null && before !== account.id) {
        // The account before did not sign out here (its session expired): the number on the app's icon was its own.
        void showAppBadge(0);
      }
      writeDeviceAccount(account.id);
      locale = account.locale;
    } catch (error) {
      // Preloading while hovering over a link must not send anyone to sign-in.
      if (preload || !hasErrorCode(error, "unauthenticated")) {
        throw error;
      }
      if (redirectToLogin(location.href)) {
        // The browser is leaving the page; until then the navigation stays where it is.
        await new Promise<never>(() => {});
      }
      throw redirect({ to: "/login-failed", search: { reason: "incomplete" } });
    }
    loginSucceeded();
    if (preload) {
      return;
    }
    if (matches.some((match) => match.routeId === "/_app" && match.status === "success")) {
      // The app is on show and keeps the texts it has until those of the profile are there: no view waits for them, and
      // none fails with them.
      void showMessages(locale);
    } else {
      // The app does not appear in the browser's language first if the profile names another one.
      await startMessages(locale);
    }
  },
  loader: async ({ context }) => {
    // What the app shell shows first; the startup has already brought Spaces and counters. An error appears in the area
    // that needs the data, not in place of the whole application.
    void context.queryClient.prefetchInfiniteQuery(accountQueries.invitations());
    void context.queryClient.prefetchInfiniteQuery(accountQueries.joinableSpaces());
    // Which field the composer shows: until the account has answered, it is the text field.
    void context.queryClient.prefetchQuery(clientSettingQueries.one(COMPOSER_SETTING));
    // Whether animated emoji move: until the account has answered, they stand still.
    void context.queryClient.prefetchQuery(clientSettingQueries.one(ANIMATED_EMOJI_SETTING));
    await context.queryClient.prefetchQuery(spaceQueries.list());
  },
  component: App,
});

function App() {
  const ended = useSessionEnd((state) => state.ended);
  // Whoever comes here has signed in: what ended was the session before, perhaps only after its page was gone.
  useEffect(() => useSessionEnd.setState({ ended: false }), []);
  return ended ? null : <AppLayout />;
}

function AppLayout() {
  useRealtime();
  useActivitySignal();
  useVersionReload();
  useWatchDrafts();
  useFileDropGuard();
  useNotificationSetup();
  useAppBadge();
  useWindowClosed();
  useLayerHistory();
  useVisualViewport();
  const account = useSignedInAccount();
  useAppearance(account);
  useAccountClock(account);
  const content = useRef<HTMLDivElement>(null);
  const wide = useWideLayout();
  // The drawer exists only in a narrow window; whoever widens it has rail and sidebar next to the content.
  useEffect(() => {
    if (wide) {
      closeOverlay("navigation");
    }
  }, [wide]);
  // Before everything else: without a name the person cannot appear in any Space. The URL stays, and things continue
  // there afterwards.
  if (account.name === "") {
    return <NameGate account={account} />;
  }
  return (
    <AccountHotkeys>
      <AnimatedEmojiSettingProvider>
        <NavigationContext value={!wide}>
          {/* The shell fills the visible part of the window inside the device's frame: on a phone the on-screen keyboard
              takes the rest. Its glow lies behind the Space rail and the sidebar; the panels float on it. In a narrow
              window the Space rail is in the navigation drawer; the content keeps its place in the tree either way. */}
          <div
            className="shell fixed inset-x-0 top-(--app-top) flex h-(--app-height) min-w-0 pt-safe pr-safe pb-safe pl-safe"
            data-testid="app-shell"
            data-layout={wide ? "wide" : "narrow"}
          >
            {wide && <SpaceRail />}
            <div className="flex min-w-0 flex-1 flex-col">
              <ConnectionBanner />
              <NotificationPrompt next={content} />
              <Area fallback={() => null}>
                <CallHost />
              </Area>
              <div ref={content} className={cn("flex min-h-0 flex-1", wide && PANEL_FRAME)}>
                <Outlet />
              </div>
            </div>
          </div>
          {!wide && (
            <Area fallback={() => null}>
              <NavigationDrawer />
            </Area>
          )}
        </NavigationContext>
        <Area fallback={() => null}>
          <AppOverlays />
        </Area>
      </AnimatedEmojiSettingProvider>
    </AccountHotkeys>
  );
}
