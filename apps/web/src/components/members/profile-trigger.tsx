import { type ReactNode, useRef, useState } from "react";
import { useDialogClose } from "@/components/ui/use-dialog-close";
import { memberLabel } from "@/lib/members";
import { pressedElement } from "@/lib/press";
import type { ProfileSubject } from "@/lib/profile-card";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import { ProfileCard } from "./profile-card";
import { useProfileTriggers } from "./use-profile-triggers";

interface ProfileTriggerProps {
  member: ProfileSubject;
  // The name as it stands here, if it is written differently: "@Anna" in a text.
  shown?: string;
  // Next to another one for the same person, as a picture next to the name: not in the Tab order, so that a long history
  // gains one stop for each message and not two.
  secondary?: boolean;
  // In the Space's member list: there the card does not lead to it.
  inMemberList?: boolean;
  // Besides this, `data-*` attributes go to the element.
  className?: string;
  children: ReactNode;
}

// A name or a picture of a person that opens their profile card (docs/specification.md 3.3). Not inside a link, an
// option of a list or another button, which hold no control of their own.
export function ProfileTrigger({
  member,
  shown,
  secondary = false,
  inMemberList = false,
  className,
  children,
  ...attributes
}: ProfileTriggerProps) {
  const messages = useMessages();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // Whether the finger or the mouse went down on this button itself: browsers move a tap onto a button close by, and one
  // on the text below a name means the message (meantBy).
  const pressed = useRef(false);
  const leaveDialog = useDialogClose();
  if (!useProfileTriggers()) {
    return (
      <span {...attributes} className={className}>
        {children}
      </span>
    );
  }
  return (
    <>
      <button
        {...attributes}
        ref={button}
        type="button"
        tabIndex={secondary ? -1 : undefined}
        aria-label={messages.profileCard.open({ name: shown ?? memberLabel(member, messages.members.deletedAccount) })}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={cn("cursor-pointer rounded-control text-start", className)}
        onPointerDown={(event) => {
          pressed.current = event.currentTarget.contains(pressedElement(event));
          // Until the next press, wherever it is: after a finger held on the name no click may follow.
          document.addEventListener(
            "pointerdown",
            () => {
              pressed.current = false;
            },
            { capture: true, once: true },
          );
        }}
        onClick={(event) => {
          // A key and a screen reader click without having pressed (`detail` 0).
          const meant = pressed.current || event.detail === 0;
          pressed.current = false;
          if (meant) {
            setOpen(!open);
          }
        }}
        data-own-press
        data-profile-of={member.id}
      >
        {children}
      </button>
      {open && (
        <ProfileCard
          member={member}
          origin={button}
          inMemberList={inMemberList}
          onClose={() => setOpen(false)}
          leaveDialog={leaveDialog}
        />
      )}
    </>
  );
}
