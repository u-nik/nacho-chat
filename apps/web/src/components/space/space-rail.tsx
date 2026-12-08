import { Plus, TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";
import { AccountInvitationsButton } from "@/components/account/account-invitations-button";
import { AccountMenu } from "@/components/account/account-menu";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { Area } from "@/components/layout/area";
import { ConnectionStatus } from "@/components/layout/connection-status";
import { Button } from "@/components/ui/button";
import { canCreateSpaces } from "@/lib/permissions";
import { useMessages } from "@/messages";
import { CreateSpaceDialog } from "./create-space-dialog";
import { SpaceRailList } from "./space-rail-list";

// The Space rail on the far left: all of the account's Spaces, creating (where the account may), open invitations and the
// account.
export function SpaceRail() {
  const messages = useMessages();
  const account = useSignedInAccount();
  const [creating, setCreating] = useState(false);
  const rail = useRef<HTMLElement>(null);
  return (
    <nav
      ref={rail}
      aria-label={messages.shell.spaces}
      className="flex w-16 shrink-0 flex-col items-center gap-2 border-r border-border bg-sunken py-3"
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
          className="text-muted"
          onClick={() => setCreating(true)}
          data-testid="create-space"
        >
          <Plus aria-hidden="true" />
        </Button>
      )}
      <AccountInvitationsButton />
      <div className="mt-auto flex flex-col items-center gap-3 pt-2">
        <ConnectionStatus compact />
        <Area>
          <AccountMenu />
        </Area>
      </div>
      <CreateSpaceDialog open={creating} onOpenChange={setCreating} fallbackFocus={() => rail.current} />
    </nav>
  );
}
