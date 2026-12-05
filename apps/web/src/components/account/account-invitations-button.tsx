import { useInfiniteQuery } from "@tanstack/react-query";
import { Mail } from "lucide-react";
import { useState } from "react";
import { Area } from "@/components/layout/area";
import { buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { accountQueries } from "@/lib/queries/account";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { AccountInvitationList } from "./account-invitation-list";

// Zugang zu den offenen Einladungen in der Space-Leiste, mit Zähler.
export function AccountInvitationsButton() {
  const messages = useMessages();
  const [open, setOpen] = useState(false);
  const { data } = useInfiniteQuery(accountQueries.invitations());
  const loaded = data?.pages.reduce((sum, page) => sum + page.items.length, 0) ?? 0;
  // Stehen weitere Seiten aus, ist die Zahl eine Untergrenze.
  const more = data?.pages.at(-1)?.nextCursor != null;
  const count = more ? `${loaded}+` : String(loaded);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        aria-label={loaded > 0 ? messages.shell.invitationsWithCount(count) : messages.shell.invitations}
        title={messages.shell.invitations}
        className={cn(buttonVariants({ variant: "ghost" }), "relative size-10 px-0 text-muted")}
        data-testid="account-invitations-button"
        data-count={loaded}
      >
        <Mail aria-hidden="true" />
        {loaded > 0 && (
          <span
            aria-hidden="true"
            className="absolute -top-1 -right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1 text-caption text-accent-foreground"
          >
            {count}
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
