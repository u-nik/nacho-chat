import { Plus, TriangleAlert } from "lucide-react";
import { AccountInvitationsButton } from "@/components/account/account-invitations-button";
import { AccountMenu } from "@/components/account/account-menu";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { Area } from "@/components/layout/area";
import { ConnectionStatus } from "@/components/layout/connection-status";
import { PresenceIcon } from "@/components/members/presence-icon";
import { Button } from "@/components/ui/button";
import { showOverlay } from "@/lib/overlays";
import { canCreateSpaces } from "@/lib/permissions";
import { useMessages } from "@/messages";
import { SpaceRailList } from "./space-rail-list";
import { useActiveSpace } from "./use-active-space";

// The account at the foot of the rail, with one's own presence in the Space that is open: as one has set it there
// (OwnStatus), away or online. Outside a Space, the avatar alone, with the mark of a pause (AccountMenu).
function RailAccount() {
  const space = useActiveSpace();
  return (
    <AccountMenu
      badge={
        space !== null && (
          <PresenceIcon
            status={space.membership.away ? "away" : "online"}
            memberId={space.membership.memberId}
            badge
            className="absolute -right-1 -bottom-1"
          />
        )
      }
    />
  );
}

// The Space rail on the far left, on the shell: all of the account's Spaces, creating (where the account may), open
// invitations and the account. Its dialog for a new Space is a shell overlay: turning the phone moves the rail, not the
// dialog.
export function SpaceRail() {
  const messages = useMessages();
  const account = useSignedInAccount();
  return (
    <nav
      aria-label={messages.shell.spaces}
      className="nav-scope flex w-16 shrink-0 flex-col items-center gap-4 pt-3 pb-3"
      data-space-rail=""
      data-testid="space-rail"
    >
      <Area
        fallback={(_error, retry) => (
          <Button
            variant="ghost"
            size="iconLg"
            aria-label={`${messages.shell.spacesFailed} ${messages.errorView.retry}`}
            title={messages.shell.spacesFailed}
            className="text-warning"
            onClick={retry}
            data-testid="space-rail-error"
          >
            <TriangleAlert aria-hidden="true" />
          </Button>
        )}
      >
        <SpaceRailList />
      </Area>
      {canCreateSpaces(account) && (
        <Button
          variant="ghost"
          size="iconLg"
          aria-label={messages.shell.createSpace}
          title={messages.shell.createSpace}
          className="rounded-surface border border-dashed border-control text-muted"
          onClick={() => showOverlay("create-space")}
          data-testid="create-space"
        >
          <Plus aria-hidden="true" />
        </Button>
      )}
      <AccountInvitationsButton />
      <div className="mt-auto flex flex-col items-center gap-3 pt-2">
        <ConnectionStatus compact />
        <Area>
          <RailAccount />
        </Area>
      </div>
    </nav>
  );
}
