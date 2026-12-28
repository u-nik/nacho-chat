import { type RefObject, useRef } from "react";
import { Area } from "@/components/layout/area";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { useWideLayout } from "@/components/layout/use-wide-layout";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { memberLabel } from "@/lib/members";
import type { ProfileSubject } from "@/lib/profile-card";
import { useMessages } from "@/messages";
import { ProfileDetails } from "./profile-details";

interface ProfileCardProps {
  member: ProfileSubject;
  // The name or picture it opened from: it stands there, and focus returns there.
  origin: RefObject<HTMLButtonElement | null>;
  inMemberList: boolean;
  onClose: () => void;
  // Closes the dialog the name stands in, such as the members of a channel; without one it does nothing.
  leaveDialog: () => void;
}

// The card itself takes focus: what it can do is still loading, and a screen reader begins with whose card it is.
function focusCard(event: Event) {
  event.preventDefault();
  if (event.target instanceof HTMLElement) {
    event.target.focus();
  }
}

// The profile card of a member: next to the name or picture it opened from, in a narrow window as a sheet from the
// bottom. There only while it is open.
export function ProfileCard({ member, origin, inMemberList, onClose, leaveDialog }: ProfileCardProps) {
  const messages = useMessages();
  const sheet = !useWideLayout();
  const label = messages.profileCard.label({ name: memberLabel(member, messages.members.deletedAccount) });
  // The person went on elsewhere with a click or with Tab: focus stays where they are.
  const wentOn = useRef(false);
  // What happens in the conversation once the card is gone, such as a name that goes into the composer.
  const next = useRef<(() => void) | null>(null);

  const closed = (event: Event) => {
    event.preventDefault();
    if (next.current !== null) {
      // After a dialog that closes along with the card: it returns focus to where it opened from in this same turn.
      window.setTimeout(next.current);
    } else if (!wentOn.current) {
      origin.current?.focus();
    }
  };
  const details = (
    <Area>
      <FocusKeeper>
        <ProfileDetails
          subject={member}
          inMemberList={inMemberList}
          onLeave={(then) => {
            next.current = then ?? null;
            onClose();
            leaveDialog();
          }}
        />
      </FocusKeeper>
    </Area>
  );

  if (sheet) {
    return (
      <Sheet open onOpenChange={onClose}>
        <SheetContent
          side="bottom"
          closeLabel={messages.common.close}
          aria-describedby={undefined}
          onOpenAutoFocus={focusCard}
          onCloseAutoFocus={closed}
          data-testid="profile-card"
          data-member-id={member.id}
        >
          <SheetTitle className="sr-only">{label}</SheetTitle>
          <div className="overflow-y-auto p-4 pr-14">{details}</div>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Popover open onOpenChange={onClose}>
      <PopoverAnchor virtualRef={origin} />
      <PopoverContent
        // Beside the name, not below it: the card grows once it is loaded, and there it moves up for that instead of
        // ending at the edge of the window.
        side="right"
        align="start"
        sideOffset={8}
        aria-label={label}
        className="max-h-(--radix-popover-content-available-height) w-80 overflow-y-auto"
        onOpenAutoFocus={focusCard}
        onInteractOutside={(event) => {
          // A click on the name it opened from closes the card by itself.
          if (event.target instanceof Node && origin.current?.contains(event.target) === true) {
            event.preventDefault();
          } else {
            wentOn.current = true;
          }
        }}
        onCloseAutoFocus={closed}
        data-testid="profile-card"
        data-member-id={member.id}
      >
        {details}
      </PopoverContent>
    </Popover>
  );
}
