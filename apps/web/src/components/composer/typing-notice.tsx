import type { TypingPlace } from "@/lib/realtime/signals";
import { useTypingNotice } from "@/lib/realtime/use-typing";
import { useMessages } from "@/messages";

interface TypingNoticeProps {
  place: TypingPlace;
  ownMemberId: string;
}

// Who is typing here right now, in a line above the composer. The line is always there, even when empty: otherwise the
// field would jump as soon as someone starts typing.
export function TypingNotice({ place, ownMemberId }: TypingNoticeProps) {
  const texts = useMessages().composer.typing;
  const notice = useTypingNotice(place, ownMemberId);
  let text = "";
  if (notice?.kind === "several") {
    text = texts.several;
  } else if (notice?.kind === "named") {
    const [first = "", second, third] = notice.names;
    if (third !== undefined && second !== undefined) {
      text = texts.three(first, second, third);
    } else {
      text = second === undefined ? texts.one(first) : texts.two(first, second);
    }
  }
  return (
    <p
      aria-live="polite"
      className="min-h-5 truncate text-caption text-muted"
      data-testid="typing-notice"
      data-typing={notice !== null}
    >
      {text}
    </p>
  );
}
