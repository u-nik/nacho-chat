import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { useLocale, useMessages } from "@/messages";
import type { Passkey } from "@/types";

interface PasskeyListProps {
  passkeys: readonly Passkey[];
  onRemove: (passkey: Passkey) => void;
}

// The passkeys of the account by name, with what removes one.
export function PasskeyList({ passkeys, onRemove }: PasskeyListProps) {
  const locale = useLocale();
  const texts = useMessages().profile.security.passkeys;
  return (
    <ul
      aria-label={texts.title}
      className="flex flex-col divide-y divide-border rounded-control border border-border"
      data-testid="passkey-list"
    >
      {passkeys.map((passkey) => (
        <li key={passkey.id} className="flex flex-wrap items-center justify-between gap-3 p-3" data-testid="passkey">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <p className="wrap-anywhere" data-testid="passkey-name">
              {passkey.name}
            </p>
            <p className="text-caption text-muted">{texts.addedOn({ date: formatDate(locale, passkey.addedAt) })}</p>
          </div>
          <Button
            variant="secondary"
            onClick={() => onRemove(passkey)}
            aria-label={texts.remove.label({ name: passkey.name })}
            data-testid="passkey-remove"
          >
            {texts.remove.button}
          </Button>
        </li>
      ))}
    </ul>
  );
}
