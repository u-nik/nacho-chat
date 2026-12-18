import { Braces } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { insertText, placeholderFor, type Variable, variableLabel, variableLabels } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowTrigger } from "@/types";

type TextField = HTMLTextAreaElement | HTMLInputElement;

interface InsertVariableProps<F extends TextField> {
  // The field the placeholder goes into, at its caret, and what it holds.
  field: RefObject<F | null>;
  text: string;
  onChange: (text: string) => void;
  // The variables available at the step, and the trigger, which says who `trigger.member` is and names the variables a
  // call hands over.
  variables: readonly Variable[];
  trigger: WorkflowTrigger;
  // Prefixes the test IDs: `step` gives `step-insert-variable`, `step-variables` and `step-variable`.
  testId: string;
}

// "Insert variable": writes the placeholder of a variable that is available at the step into a field, at the caret, and
// puts the caret behind it once the menu has closed.
export function InsertVariable<F extends TextField>({
  field,
  text,
  onChange,
  variables,
  trigger,
  testId,
}: InsertVariableProps<F>) {
  const messages = useMessages();
  const texts = messages.workflows.editor.sendMessage;
  const stepNames = messages.workflows.editor.stepVariableNames;
  const names = variableLabels(
    trigger,
    messages.workflows.editor.variableNames,
    messages.workflows.editor.triggerMemberNames,
    messages.workflows.editor.dataVariableName,
  );
  // Where the caret goes once the placeholder is in the field and the menu has closed.
  const inserted = useRef<number | null>(null);
  const [caret, setCaret] = useState<number | null>(null);

  useEffect(() => {
    if (caret !== null) {
      field.current?.focus();
      field.current?.setSelectionRange(caret, caret);
      setCaret(null);
    }
  }, [caret, field]);

  const insert = (name: string) => {
    const current = field.current;
    const at = insertText(
      text,
      current?.selectionStart ?? text.length,
      current?.selectionEnd ?? text.length,
      placeholderFor(name),
    );
    inserted.current = at.caret;
    onChange(at.text);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size="sm" data-testid={`${testId}-insert-variable`}>
          <Braces aria-hidden="true" />
          {texts.insert}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-w-xs"
        onCloseAutoFocus={(event) => {
          // The placeholder is in the field: writing goes on there, behind it.
          if (inserted.current !== null) {
            event.preventDefault();
            setCaret(inserted.current);
            inserted.current = null;
          }
        }}
        data-testid={`${testId}-variables`}
      >
        <DropdownMenuLabel>{texts.variables}</DropdownMenuLabel>
        {variables.map((variable) => (
          <DropdownMenuItem
            key={variable.name}
            onSelect={() => insert(variable.name)}
            data-testid={`${testId}-variable`}
            data-name={variable.name}
            data-type={variable.type}
          >
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{variableLabel(variable.name, names, stepNames, variable.output)}</span>
              <span className="truncate font-mono text-caption text-muted">{placeholderFor(variable.name)}</span>
            </span>
            <span className="text-caption text-muted">{texts.types[variable.type]}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
