import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";

interface CharacterCounterProps {
  id?: string;
  // Freie Zeichen; negativ: so viele sind zu viel.
  remaining: number;
  testId: string;
}

// Der Zähler unter einem Textfeld für Nachrichten, sobald die Grenze in Sicht ist: was noch frei ist, und in der Farbe des Fehlers, was zu viel ist.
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
      {remaining < 0 ? texts.tooLong(-remaining) : texts.remaining(remaining)}
    </p>
  );
}
