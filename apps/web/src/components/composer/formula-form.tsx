import { type KeyboardEvent, useId, useState } from "react";
import { FormField } from "@/components/form/form-field";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { FORMULA_LENGTH_MAX } from "@/constants/chat";
import { isSubmitKey } from "@/lib/composer";
import type { FormulaState } from "@/lib/rich-text/view";
import { lengthOf } from "@/lib/text";
import { useMessages } from "@/messages";
import { FormulaPreview } from "./formula-preview";
import { useEnterSends } from "./use-enter-sends";

interface FormulaFormProps {
  // What it begins with: the formula to change, or the selected text.
  initial: FormulaState;
  // Whether a formula here can stand on a line of its own.
  ownLines: boolean;
  onApply: (formula: FormulaState) => void;
  // null: there is no formula yet.
  onRemove: (() => void) | null;
}

// Writes or changes a formula of the rich-text field (specification 3.7): its LaTeX, how it looks, and where it stands.
// Enter applies it, as in the dialog for a link.
export function FormulaForm({ initial, ownLines, onApply, onRemove }: FormulaFormProps) {
  const texts = useMessages().composer.format;
  const enterApplies = useEnterSends();
  const [source, setSource] = useState(initial.source);
  const [display, setDisplay] = useState(initial.display);
  // After the first attempt to apply it, the error follows what is typed.
  const [checked, setChecked] = useState(false);
  const previewId = useId();
  const onOwnLine = display && ownLines;
  const formula = source.trim();
  const problem =
    formula === ""
      ? texts.formulaEmpty
      : lengthOf(formula) > FORMULA_LENGTH_MAX
        ? texts.formulaTooLong({ max: FORMULA_LENGTH_MAX })
        : formula.includes("$$")
          ? texts.formulaDollars
          : null;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        // React passes a submit on through the portal: the composer's form around the toolbar would send.
        event.stopPropagation();
        setChecked(true);
        if (problem === null) {
          onApply({ source: formula, display: onOwnLine });
        }
      }}
    >
      <FormField
        label={texts.formulaLabel}
        hint={texts.formulaHint}
        error={checked ? problem : null}
        testId="format-formula"
      >
        {(control) => (
          <Textarea
            {...control}
            value={source}
            rows={2}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="max-h-40 min-h-16 font-mono text-code"
            onChange={(event) => setSource(event.target.value)}
            onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
              if (isSubmitKey(event.nativeEvent, enterApplies)) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            data-testid="format-formula-input"
          />
        )}
      </FormField>
      <div className="flex flex-col gap-2">
        <p id={previewId} className="text-label">
          {texts.formulaPreview}
        </p>
        <FormulaPreview source={problem === null ? formula : ""} display={onOwnLine} labelledBy={previewId} />
      </div>
      <FormField label={texts.formulaPlace} hint={ownLines ? undefined : texts.formulaOnlyInText}>
        {(control) => (
          <NativeSelect
            {...control}
            value={onOwnLine ? "block" : "inline"}
            disabled={!ownLines}
            onChange={(event) => setDisplay(event.target.value === "block")}
            data-testid="format-formula-place"
          >
            <option value="inline">{texts.formulaInText}</option>
            <option value="block">{texts.formulaOwnLine}</option>
          </NativeSelect>
        )}
      </FormField>
      <div className="flex flex-wrap justify-end gap-2">
        {onRemove !== null && (
          <Button variant="outline" size="sm" onClick={onRemove} data-testid="format-formula-remove">
            {texts.formulaRemove}
          </Button>
        )}
        <Button type="submit" size="sm" data-testid="format-formula-apply">
          {texts.formulaApply}
        </Button>
      </div>
    </form>
  );
}
