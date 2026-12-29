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
import { type MemberActions, roleKey } from "@/lib/roles";
import { useMessages } from "@/messages";
import type { Member } from "@/types";
import type { MemberActionHandlers } from "./use-member-actions";

interface MemberMenuProps {
  member: Member;
  // The displayed name, for the button's label.
  name: string;
  allowed: MemberActions;
  handlers: MemberActionHandlers;
  onRename: () => void;
}

// The menu of a row in the member list; it shows only what `memberActions` allows for this pair.
export function MemberMenu({ member, name, allowed, handlers, onRename }: MemberMenuProps) {
  const messages = useMessages();
  const texts = messages.members;
  const manages = allowed.setStatus || allowed.remove;
  const own = allowed.rename || allowed.leave;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={texts.actionsFor({ name })}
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
              value={roleKey(member)}
              // The selection comes back as text; only one of the offered roles is passed on.
              onValueChange={(value) => {
                const choice = allowed.roles.find((candidate) => candidate.key === value);
                if (choice !== undefined) {
                  handlers.changeRole(member, choice);
                }
              }}
            >
              {allowed.roles.map((choice) => (
                <DropdownMenuRadioItem
                  key={choice.key}
                  value={choice.key}
                  disabled={choice.lock !== null}
                  data-testid="member-role-option"
                  data-role={choice.key}
                  data-lock={choice.lock ?? undefined}
                >
                  <span className="flex min-w-0 flex-col py-1">
                    <span className="truncate">{choice.customRole?.name ?? messages.roles[choice.role]}</span>
                    {choice.lock !== null && (
                      <span className="text-caption text-muted">{texts.roleLocks[choice.lock]}</span>
                    )}
                  </span>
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
