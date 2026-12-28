import { Copy } from "lucide-react";
import { toast } from "sonner";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { EXAMPLE_COLORS } from "@/constants/themes";
import { formatShareCode, THEME_COLOR_KEYS } from "@/lib/theme";
import { useMessages } from "@/messages";
import type { Space, ThemeColors } from "@/types";
import { ThemePreview } from "./theme-preview";
import { useCustomColorsForm } from "./use-custom-colors-form";

interface CustomColorsFormProps {
  space: Space;
  initial: ThemeColors;
}

// The four colors, each with a picker and a hex field, the preview, and the share code.
export function CustomColorsForm({ space, initial }: CustomColorsFormProps) {
  const messages = useMessages();
  const texts = messages.members.profile.customColors;
  const form = useCustomColorsForm(space, initial);
  useFormDialogGuard({ dirty: form.dirty, busy: form.busy });

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(form.code);
      toast.success(texts.copied, { testId: "toast-colors-copied" });
    } catch {
      // Without permission for the clipboard, the code can still be copied from its field by hand.
      toast.error(texts.copyFailed, { testId: "toast-colors-copy-failed" });
    }
  };

  return (
    <form onSubmit={form.submit} noValidate className="flex flex-col gap-6" data-testid="custom-colors-form">
      <fieldset disabled={form.busy} className="grid gap-4 sm:grid-cols-2">
        {THEME_COLOR_KEYS.map((key) => {
          const label = texts.fields[key];
          return (
            <FormField
              key={key}
              label={label}
              hint={texts.hints[key]}
              error={form.invalid(key) ? texts.invalid({ example: EXAMPLE_COLORS[key] }) : null}
              testId={`custom-color-${key}`}
            >
              {(control) => (
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={form.colors[key]}
                    onChange={(event) => form.setColor(key, event.target.value)}
                    aria-label={texts.picker({ field: label })}
                    className="h-10 w-12 shrink-0 cursor-pointer rounded-control border border-control bg-surface p-1 pointer-coarse:size-touch"
                    data-testid={`custom-color-${key}-picker`}
                  />
                  <Input
                    {...control}
                    value={form.drafts[key]}
                    onChange={(event) => form.setColor(key, event.target.value.trim())}
                    maxLength={7}
                    spellCheck={false}
                    autoComplete="off"
                    className="font-mono"
                    data-testid={`custom-color-${key}`}
                  />
                </div>
              )}
            </FormField>
          );
        })}
      </fieldset>
      <ThemePreview colors={form.colors} />
      <p className="text-caption text-muted" data-testid="custom-colors-readable">
        {texts.readable}
      </p>
      <FormField
        label={texts.shareCode}
        hint={texts.shareHint}
        error={form.codeInvalid ? texts.codeInvalid({ example: formatShareCode(EXAMPLE_COLORS) }) : null}
        testId="custom-colors-code"
      >
        {(control) => (
          <div className="flex flex-wrap gap-2">
            <Input
              {...control}
              value={form.code}
              onChange={(event) => form.setCode(event.target.value)}
              onBlur={form.leaveCode}
              disabled={form.busy}
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 font-mono"
              data-testid="custom-colors-code"
            />
            <Button variant="secondary" onClick={() => void copy()} data-testid="custom-colors-copy">
              <Copy aria-hidden="true" />
              {texts.copy}
            </Button>
          </div>
        )}
      </FormField>
      {form.error !== null && <ErrorNote error={form.error} testId="custom-colors-error" />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy}>
            {texts.cancel}
          </Button>
        </DialogClose>
        <SubmitButton busy={form.busy} label={texts.save} busyLabel={texts.saving} data-testid="custom-colors-submit" />
      </DialogFooter>
    </form>
  );
}
