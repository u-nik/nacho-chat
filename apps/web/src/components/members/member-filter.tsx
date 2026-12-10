import { Luggage, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";

interface MemberFilterProps {
  // `guest`: only the guests; otherwise everybody.
  value: "guest" | undefined;
  onChange: (value: "guest" | undefined) => void;
}

// Whom the member list shows: everybody or only the guests. The pressed button is the current choice.
export function MemberFilter({ value, onChange }: MemberFilterProps) {
  const texts = useMessages().members.filter;
  return (
    <fieldset className="flex flex-wrap gap-2" data-testid="member-filter">
      <legend className="sr-only">{texts.label}</legend>
      <Button
        variant="secondary"
        size="sm"
        aria-pressed={value === undefined}
        className="aria-pressed:border-control aria-pressed:bg-surface-raised"
        onClick={() => onChange(undefined)}
        data-testid="member-filter-all"
      >
        <Users aria-hidden="true" />
        {texts.all}
      </Button>
      <Button
        variant="secondary"
        size="sm"
        aria-pressed={value === "guest"}
        className="aria-pressed:border-control aria-pressed:bg-surface-raised"
        onClick={() => onChange("guest")}
        data-testid="member-filter-guests"
      >
        <Luggage aria-hidden="true" />
        {texts.guests}
      </Button>
    </fieldset>
  );
}
