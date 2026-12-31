import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { type ReminderHandlers, useReminderChoices } from "@/components/saved/use-reminder-choices";
import { cn } from "@/lib/utils";
import { useMessages } from "@/messages";
import type { SavedMessageMark } from "@/types";

// An entry in the menu of a message.
export interface MenuEntry {
  testId: string;
  icon: LucideIcon;
  label: string;
  run: () => void;
  // Editing and reacting take focus to the editing field or the picker, not back to the menu's button.
  handsOverFocus?: boolean;
  danger?: boolean;
  // Editing, what the message said before, and deleting stand apart from the rest.
  apart?: boolean;
  // Opens the times of "Remind me" instead of doing something.
  remind?: boolean;
}

const ITEM =
  "flex min-h-touch w-full items-center gap-3 rounded-control px-3 text-left text-body transition-colors hover:bg-surface-raised [&_svg]:size-4 [&_svg]:shrink-0";
const LIST = "flex flex-col gap-1 overflow-y-auto p-2";
const APART = "mt-1 border-t border-border pt-2";

interface MessageMenuListProps {
  entries: readonly MenuEntry[];
  // The person's entry for the message among what they saved; null if they have not saved it.
  mark: SavedMessageMark | null;
  reminders: ReminderHandlers;
  // Closes the sheet and does what was chosen.
  onChoose: (choice: { run: () => void; handsOverFocus?: boolean }) => void;
}

// The menu of a message as a list in the sheet of the narrow layout. The times of "Remind me", a menu beside its entry
// elsewhere, take the place of the list here, with a way back.
export function MessageMenuList({ entries, mark, reminders, onChoose }: MessageMenuListProps) {
  const [reminding, setReminding] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  const remind = useRef<HTMLButtonElement>(null);
  // The button that was tapped goes with its list: focus follows to the way back, and from there to the entry again.
  const wasReminding = useRef(reminding);
  useEffect(() => {
    if (wasReminding.current !== reminding) {
      wasReminding.current = reminding;
      (reminding ? back : remind).current?.focus();
    }
  }, [reminding]);

  if (reminding) {
    return <ReminderList mark={mark} reminders={reminders} onChoose={onChoose} onBack={setReminding} backRef={back} />;
  }
  return (
    <ul className={LIST}>
      {entries.map((entry) => (
        <li key={entry.testId} className={cn(entry.apart && APART)}>
          <button
            type="button"
            ref={entry.remind ? remind : undefined}
            className={cn(ITEM, entry.danger && "text-danger hover:bg-danger/10")}
            onClick={() => (entry.remind ? setReminding(true) : onChoose(entry))}
            data-testid={entry.testId}
          >
            <entry.icon aria-hidden="true" />
            {entry.label}
            {entry.remind && <ChevronRight aria-hidden="true" className="ml-auto" />}
          </button>
        </li>
      ))}
    </ul>
  );
}

interface ReminderListProps extends Omit<MessageMenuListProps, "entries"> {
  onBack: (reminding: false) => void;
  backRef: RefObject<HTMLButtonElement | null>;
}

function ReminderList({ mark, reminders, onChoose, onBack, backRef }: ReminderListProps): ReactNode {
  const messages = useMessages();
  const choices = useReminderChoices(mark, reminders);
  return (
    <ul className={LIST} aria-label={messages.saved.remind}>
      <li>
        <button
          type="button"
          ref={backRef}
          className={cn(ITEM, "text-muted")}
          onClick={() => onBack(false)}
          data-testid="reminder-back"
        >
          <ChevronLeft aria-hidden="true" />
          {messages.common.back}
        </button>
      </li>
      {choices.map((choice, index) => (
        <li key={choice.key} className={cn((index === 0 || choice.key === "custom") && APART)}>
          <button
            type="button"
            className={ITEM}
            onClick={() => onChoose(choice)}
            data-testid={choice.testId}
            data-kind={choice.key}
            data-at={choice.at?.toISOString()}
          >
            {choice.icon !== null && <choice.icon aria-hidden="true" />}
            {choice.label}
            {choice.hint !== null && <span className="ml-auto text-caption text-muted">{choice.hint}</span>}
          </button>
        </li>
      ))}
    </ul>
  );
}
