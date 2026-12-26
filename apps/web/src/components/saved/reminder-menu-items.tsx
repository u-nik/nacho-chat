import { Fragment } from "react";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import type { SavedMessageMark } from "@/types";
import { type ReminderHandlers, useReminderChoices } from "./use-reminder-choices";

interface ReminderMenuItemsProps extends ReminderHandlers {
  // The person's entry for the message; null if they have not saved it.
  mark: SavedMessageMark | null;
}

// The entries of a menu "Remind me".
export function ReminderMenuItems({ mark, ...handlers }: ReminderMenuItemsProps) {
  return useReminderChoices(mark, handlers).map((choice) => (
    <Fragment key={choice.key}>
      {choice.key === "custom" && <DropdownMenuSeparator />}
      <DropdownMenuItem
        onSelect={choice.run}
        data-testid={choice.testId}
        data-kind={choice.key}
        data-at={choice.at?.toISOString()}
      >
        {choice.icon !== null && <choice.icon aria-hidden="true" />}
        {choice.label}
        {choice.hint !== null && <span className="ms-auto ps-4 text-caption text-muted">{choice.hint}</span>}
      </DropdownMenuItem>
    </Fragment>
  ));
}
