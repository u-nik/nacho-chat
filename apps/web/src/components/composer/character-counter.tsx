import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";

interface CharacterCounterProps {
  id?: string;
  // Characters left; negative: this many are too many.
  remaining: number;
  testId: string;
}

// The counter below a text field for messages, once the limit is in sight: what is left, and, in the error color, what
// is too much.
export function CharacterCounter({ id, remaining, testId }: CharacterCounterProps) {
  const texts = useMessages().composer;
  return (
    <p
      id={id}
      role="status"
      className={cn("text-caption", remaining < 0 ? "text-danger" : "text-muted")}
      data-testid={testId}
      data-remaining={remaining}
    >
      {remaining < 0 ? texts.tooLong({ count: -remaining }) : texts.remaining({ count: remaining })}
    </p>
  );
}
