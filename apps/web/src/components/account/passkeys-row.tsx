import { useEffect, useRef, useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { Button } from "@/components/ui/button";
import { inDesktopApp } from "@/lib/desktop";
import { keepFocusIn } from "@/lib/focus";
import { passkeysSupported } from "@/lib/passkeys";
import { useMessages } from "@/messages";
import type { Passkey } from "@/types";
import { PasskeyAddForm } from "./passkey-add-form";
import { PasskeyList } from "./passkey-list";
import { PasskeyRemoveForm } from "./passkey-remove-form";
import { SecurityRow } from "./security-row";

interface PasskeysRowProps {
  passkeys: readonly Passkey[];
  // Whether the account has one-time codes as well: they stay a second factor without any passkey.
  hasOneTimeCodes: boolean;
  hasPassword: boolean;
}

// The passkeys of the account, any of which signs in after the password (docs/specification.md 5.3).
export function PasskeysRow({ passkeys, hasOneTimeCodes, hasPassword }: PasskeysRowProps) {
  const texts = useMessages().profile.security.passkeys;
  const [dialog, setDialog] = useState<"add" | "remove" | null>(null);
  // Both as when the dialog opened: it keeps its text while the list changes behind it.
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const [firstFactor, setFirstFactor] = useState(true);
  // The button "Remove" goes with its passkey, after the dialog or when the list loads again: focus stays in the row.
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    const area = row.current;
    return area === null ? undefined : keepFocusIn(area);
  }, []);
  // The app signs in through the browser and has no passkeys of its own.
  const place = inDesktopApp() ? "app" : passkeysSupported() ? "here" : "unsupported";
  // Nothing else is left without the passkey to remove, also once it is gone from the list behind the dialog.
  const lastFactor = !hasOneTimeCodes && passkeys.every((passkey) => passkey.id === removing?.id);
  const state = passkeys.length === 0 ? texts.none : texts.some({ count: passkeys.length });
  return (
    <>
      <SecurityRow
        ref={row}
        title={texts.title}
        testId="security-passkeys"
        actions={
          place === "here" && (
            <Button
              variant="secondary"
              onClick={() => {
                setFirstFactor(passkeys.length === 0 && !hasOneTimeCodes);
                setDialog("add");
              }}
              data-testid="passkey-add"
            >
              {texts.add.button}
            </Button>
          )
        }
        details={
          passkeys.length === 0 ? undefined : (
            <PasskeyList
              passkeys={passkeys}
              onRemove={(passkey) => {
                setRemoving(passkey);
                setDialog("remove");
              }}
            />
          )
        }
      >
        <p data-testid="passkeys-state" data-state={passkeys.length === 0 ? "off" : "on"}>
          {place === "here" ? state : `${state} ${place === "app" ? texts.addInBrowser : texts.unsupported}`}
        </p>
      </SecurityRow>
      <FormDialog
        open={dialog === "add"}
        onOpenChange={(open) => setDialog(open ? "add" : null)}
        title={texts.add.title}
        description={firstFactor ? texts.add.textFirst : texts.add.text}
        size="xl"
        testId="passkey-add-dialog"
      >
        <PasskeyAddForm hasPassword={hasPassword} onDone={() => setDialog(null)} />
      </FormDialog>
      <FormDialog
        open={dialog === "remove"}
        onOpenChange={(open) => setDialog(open ? "remove" : null)}
        title={texts.remove.title({ name: removing?.name ?? "" })}
        description={lastFactor ? texts.remove.textLast : texts.remove.text}
        size="md"
        testId="passkey-remove-dialog"
        fallbackFocus={() => row.current}
      >
        {removing !== null && <PasskeyRemoveForm passkey={removing} hasPassword={hasPassword} />}
      </FormDialog>
    </>
  );
}
