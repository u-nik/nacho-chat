import { DoorOpen, Ellipsis, PenLine, UserRoundCheck, UserRoundMinus, UserRoundX } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { MemberActions } from "@/lib/permissions";
import { useMessages } from "@/messages";
import type { Member, Role } from "@/types";
import type { MemberActionHandlers } from "./use-member-actions";

interface MemberMenuProps {
  member: Member;
  // Der angezeigte Name, für die Beschriftung der Schaltfläche.
  name: string;
  allowed: MemberActions;
  handlers: MemberActionHandlers;
  onRename: () => void;
}

// Das Menü einer Zeile der Mitgliederliste; es zeigt nur, was `memberActions` für dieses Paar erlaubt.
export function MemberMenu({ member, name, allowed, handlers, onRename }: MemberMenuProps) {
  const messages = useMessages();
  const texts = messages.members;
  const manages = allowed.setStatus || allowed.remove;
  const own = allowed.rename || allowed.leave;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={texts.actionsFor(name)}
        disabled={handlers.busy}
        className={buttonVariants({ variant: "ghost", size: "icon" })}
        data-testid="member-menu"
      >
        <Ellipsis aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" data-testid="member-menu-content">
        {allowed.roles.length > 0 && (
          <>
            <DropdownMenuLabel>{texts.role}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={member.role}
              // Die Auswahl kommt als Text zurück; nur eine der angebotenen Rollen wird weitergegeben.
              onValueChange={(value) => {
                const role = allowed.roles.find((candidate) => candidate === value);
                if (role !== undefined) {
                  handlers.changeRole(member, role);
                }
              }}
            >
              {allowed.roles.map((role: Role) => (
                <DropdownMenuRadioItem key={role} value={role} data-testid="member-role-option" data-role={role}>
                  {messages.roles[role]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </>
        )}
        {allowed.roles.length > 0 && (manages || own) && <DropdownMenuSeparator />}
        {allowed.setStatus &&
          (member.status === "deactivated" ? (
            <DropdownMenuItem onSelect={() => handlers.setStatus(member, "active")} data-testid="member-activate">
              <UserRoundCheck aria-hidden="true" />
              {texts.activate}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              onSelect={() => handlers.setStatus(member, "deactivated")}
              data-testid="member-deactivate"
            >
              <UserRoundMinus aria-hidden="true" />
              {texts.deactivate}
            </DropdownMenuItem>
          ))}
        {allowed.remove && (
          <DropdownMenuItem variant="danger" onSelect={() => handlers.remove(member)} data-testid="member-remove">
            <UserRoundX aria-hidden="true" />
            {texts.remove}
          </DropdownMenuItem>
        )}
        {allowed.rename && (
          <DropdownMenuItem onSelect={onRename} data-testid="member-rename">
            <PenLine aria-hidden="true" />
            {texts.rename}
          </DropdownMenuItem>
        )}
        {allowed.leave && (
          <DropdownMenuItem variant="danger" onSelect={() => handlers.leave(member)} data-testid="member-leave">
            <DoorOpen aria-hidden="true" />
            {texts.leave}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
