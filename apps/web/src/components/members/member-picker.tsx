import { useId, useState } from "react";
import { Avatar } from "@/components/account/avatar";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { isComposing } from "@/lib/composer";
import { matchingMembers } from "@/lib/participants";
import { useLocale, useMessages } from "@/messages";
import type { Member } from "@/types";
import { RoleBadge } from "./role-badge";

interface MemberPickerProps {
  // Wer sich wählen lässt, in der Reihenfolge der Liste.
  members: readonly Member[];
  selected: readonly string[];
  onToggle: (memberId: string) => void;
  // Die Höchstzahl ist erreicht: Niemand lässt sich mehr dazuwählen.
  full?: boolean;
  // Die Liste wird noch weiter geladen; die Suche findet bis dahin nur, was schon da ist.
  loading: boolean;
  disabled?: boolean;
}

// Eine Auswahl aus Mitgliedern des Space mit Suche über die geladene Liste.
export function MemberPicker({
  members,
  selected,
  onToggle,
  full = false,
  loading,
  disabled = false,
}: MemberPickerProps) {
  const texts = useMessages().memberPicker;
  const locale = useLocale();
  const [search, setSearch] = useState("");
  const id = useId();
  const shown = matchingMembers(members, search, locale);
  return (
    <div className="flex flex-col gap-3" data-testid="member-picker" data-complete={!loading}>
      <Input
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        // Enter gehört hier der Suche: Das Formular um die Auswahl sendet erst sein eigener Knopf ab. Einer Eingabemethode (IME) bleibt ihr Enter.
        onKeyDown={(event) => {
          if (event.key === "Enter" && !isComposing(event.nativeEvent)) {
            event.preventDefault();
          }
        }}
        aria-label={texts.search}
        placeholder={texts.searchPlaceholder}
        autoComplete="off"
        disabled={disabled}
        data-testid="member-search"
      />
      {shown.length === 0 && !loading ? (
        <p
          className="rounded-surface border border-border p-4 text-center text-muted"
          data-testid="member-picker-empty"
        >
          {texts.noMatch}
        </p>
      ) : (
        <ul
          aria-label={texts.options}
          className="flex max-h-64 flex-col divide-y divide-border overflow-y-auto rounded-surface border border-border"
          data-testid="member-options"
        >
          {shown.map((member) => {
            const checked = selected.includes(member.id);
            const optionId = `${id}-${member.id}`;
            return (
              <li key={member.id} className="flex items-center gap-3 px-3">
                <Checkbox
                  id={optionId}
                  checked={checked}
                  onCheckedChange={() => onToggle(member.id)}
                  disabled={disabled || (full && !checked)}
                  data-testid="member-option"
                  data-member-id={member.id}
                  data-name={member.name}
                />
                <label htmlFor={optionId} className="flex min-h-12 min-w-0 flex-1 items-center gap-3 py-2">
                  <Avatar name={member.name} src={member.avatarUrl} size="sm" />
                  <span className="min-w-0 flex-1 truncate text-label">{member.name}</span>
                  <RoleBadge role={member.role} />
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {loading && (
        <p role="status" className="text-caption text-muted" data-testid="member-picker-pending">
          {texts.loading}
        </p>
      )}
    </div>
  );
}
