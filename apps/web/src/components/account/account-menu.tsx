import { Link } from "@tanstack/react-router";
import { Download, Keyboard, LogOut, ServerCog, UserRound } from "lucide-react";
import type { ReactNode } from "react";
import { useHotkeyLabel } from "@/components/hotkeys/use-hotkey-label";
import { ErrorNote } from "@/components/layout/error-note";
import { PausedIcon } from "@/components/members/paused-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { install } from "@/lib/browser-install";
import { showOverlay } from "@/lib/overlays";
import { useMessages } from "@/messages";
import { Avatar } from "./avatar";
import { QuietMenu } from "./quiet-menu";
import { useInstallWay } from "./use-install-way";
import { useQuietTime } from "./use-quiet-time";
import { useSignOut } from "./use-sign-out";
import { useSignedInAccount } from "./use-signed-in-account";

// The account menu at the foot of the Space rail: pausing the notifications, profile, the administration for platform
// admins, keyboard shortcuts, installing the app where the browser offers it, and sign out. `badge` sits at the avatar's
// corner: the rail puts one's presence there. While the notifications are paused, the corner above it says so.
export function AccountMenu({ badge = null }: { badge?: ReactNode }) {
  const messages = useMessages();
  const account = useSignedInAccount();
  const { signOut, busy, error } = useSignOut();
  const shortcutKeys = useHotkeyLabel("shortcuts.show");
  const installable = useInstallWay() === "prompt";
  const quiet = useQuietTime();
  const paused = quiet.notice !== null;
  // The name of the button covers what is in it: the mark at the picture has to be said there.
  const label = paused ? `${messages.shell.account}, ${messages.presence.paused}` : messages.shell.account;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={label}
        title={label}
        className="relative touch-target rounded-full"
        data-testid="account-menu"
        data-email={account.email}
      >
        <Avatar id={account.id} name={account.name} src={account.avatarUrl} />
        {badge}
        {paused && (
          <span className="absolute -top-1 -right-1 flex size-4 items-center justify-center rounded-full bg-surface">
            <PausedIcon />
          </span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="end" className="w-64" data-testid="account-menu-content">
        <DropdownMenuLabel className="flex flex-col">
          <span>{messages.accountMenu.signedInAs}</span>
          <span className="truncate text-label text-foreground" data-testid="account-name">
            {account.name}
          </span>
          <span className="truncate" data-testid="account-email" data-email={account.email}>
            {account.email}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <QuietMenu control={quiet} />
        <DropdownMenuItem asChild>
          <Link to="/account" data-testid="account-profile">
            <UserRound aria-hidden="true" />
            {messages.accountMenu.profile}
          </Link>
        </DropdownMenuItem>
        {account.platformAdmin === true && (
          <DropdownMenuItem asChild>
            <Link to="/administration" data-testid="account-administration">
              <ServerCog aria-hidden="true" />
              {messages.accountMenu.administration}
            </Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => showOverlay("shortcuts")} data-testid="account-shortcuts">
          <Keyboard aria-hidden="true" />
          {messages.hotkeys.open}
          {shortcutKeys !== null && <kbd className="ml-auto font-mono text-code text-muted">{shortcutKeys}</kbd>}
        </DropdownMenuItem>
        {installable && (
          // The browser shows its own dialog; the menu closes.
          <DropdownMenuItem onSelect={() => void install()} data-testid="install-app">
            <Download aria-hidden="true" />
            {messages.accountMenu.install}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          disabled={busy}
          // The menu stays open: it shows the progress and, if signing out fails, the error.
          onSelect={(event) => {
            event.preventDefault();
            signOut();
          }}
          data-testid="sign-out"
        >
          <LogOut aria-hidden="true" />
          {busy ? messages.accountMenu.signingOut : messages.accountMenu.signOut}
        </DropdownMenuItem>
        {error !== null && (
          <div className="p-2">
            <ErrorNote error={error} testId="sign-out-error" />
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
