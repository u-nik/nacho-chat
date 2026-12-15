import { useInfiniteQuery } from "@tanstack/react-query";
import { Mail, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { Area } from "@/components/layout/area";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { usePop } from "@/components/ui/use-pop";
import { accountQueries } from "@/lib/queries/account";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { AccountInvitationList } from "./account-invitation-list";

// Access to the open invitations in the Space rail, with a counter.
export function AccountInvitationsButton() {
  const messages = useMessages();
  const [open, setOpen] = useState(false);
  const { data, isError } = useInfiniteQuery(accountQueries.invitations());
  // Without data there is no number: an error while loading does not mean "no invitations".
  const loaded = data?.pages.reduce((sum, page) => sum + page.items.length, 0) ?? null;
  const failed = data === undefined && isError;
  // If more pages are pending, the number is a lower bound.
  const more = data?.pages.at(-1)?.nextCursor != null;
  const count = more ? `${loaded}+` : String(loaded);
  const state = failed ? "error" : loaded === null ? "pending" : "loaded";
  const pop = usePop(count, loaded !== null);
  const label = failed
    ? messages.shell.invitationsFailed
    : loaded !== null && loaded > 0
      ? messages.shell.invitationsWithCount(count)
      : messages.shell.invitations;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        aria-label={label}
        title={failed ? messages.shell.invitationsFailed : messages.shell.invitations}
        className={cn(buttonVariants({ variant: "ghost", size: "iconLg" }), "relative rounded-surface text-muted")}
        data-testid="account-invitations-button"
        data-state={state}
        data-count={loaded ?? undefined}
      >
        <Mail aria-hidden="true" />
        {loaded !== null && loaded > 0 && (
          <Badge
            key={pop}
            aria-hidden="true"
            variant="count"
            className={cn("absolute -top-2 -right-2", pop > 0 && "animate-pop")}
          >
            {count}
          </Badge>
        )}
        {failed && (
          <span
            aria-hidden="true"
            className="absolute -top-1 -right-1 flex size-5 items-center justify-center rounded-full border border-warning bg-surface text-warning"
          >
            <TriangleAlert className="size-3" />
          </span>
        )}
      </DialogTrigger>
      <DialogContent closeLabel={messages.common.close} data-testid="account-invitations-dialog">
        <DialogHeader>
          <DialogTitle>{messages.accountInvitations.title}</DialogTitle>
          <DialogDescription>{messages.accountInvitations.description}</DialogDescription>
        </DialogHeader>
        <Area>
          <AccountInvitationList onAccepted={() => setOpen(false)} />
        </Area>
      </DialogContent>
    </Dialog>
  );
}
