import { BotBadge } from "@/components/members/bot-badge";
import { ExternalMark } from "@/components/members/external-mark";
import { GuestMark } from "@/components/members/guest-mark";
import { ImportedMark } from "@/components/members/imported-mark";
import { externalSpaceOf, memberLabel } from "@/lib/members";
import { useLocale, useMessages } from "@/messages";
import type { MemberRef } from "@/types";

interface ActivityActorsProps {
  members: readonly MemberRef[];
  // How many there are besides them.
  others: number;
}

// Whoever an entry of the activity is about, as a list in the person's language: "Anna, Ben and 3 others". Each name
// carries its marks.
export function ActivityActors({ members, others }: ActivityActorsProps) {
  const messages = useMessages();
  const locale = useLocale();
  const names = members.map((member) => memberLabel(member, messages.members.deletedAccount));
  const list = new Intl.ListFormat(locale, { style: "long", type: "conjunction" });
  const all = others > 0 ? [...names, messages.activity.others({ count: others })] : names;
  let index = 0;
  return list.formatToParts(all).map((part) => {
    if (part.type === "literal") {
      return part.value;
    }
    const member = members[index];
    index += 1;
    return (
      <span key={member?.id ?? "others"} className="text-label">
        {part.value}
        {member !== undefined && (
          <>
            <BotBadge kind={member.kind} />
            <GuestMark guest={member.guest} />
            <ExternalMark space={externalSpaceOf(member)} />
            <ImportedMark kind={member.kind} />
          </>
        )}
      </span>
    );
  });
}
