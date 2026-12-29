import { FileUp } from "lucide-react";
import { useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { type ChosenFile, refusedPlace, type SourceRefusal } from "@/lib/workflow-files";
import { useMessages } from "@/messages";
import { WorkflowFilePreview } from "./workflow-file-preview";

interface WorkflowFileFieldProps {
  file: ChosenFile | null;
  onChoose: (file: File | null) => void;
  // No file that can be read, after the first attempt to create.
  missing: boolean;
  refusal: SourceRefusal | null;
  disabled: boolean;
}

const KILOBYTES = Math.round(LIMITS.workflowFileBytes / 1024);

// The file a workflow is made from: the button that chooses it, why it cannot be read, at the field, as the client
// tells or as the server refused it, and what it does, before the draft is created.
export function WorkflowFileField({ file, onChoose, missing, refusal, disabled }: WorkflowFileFieldProps) {
  const texts = useMessages().workflows.form;
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const reading = file?.reading ?? null;
  const problem =
    reading !== null && !reading.ok
      ? reading.problem === "too_large"
        ? texts.fileProblem.too_large({ kilobytes: KILOBYTES })
        : texts.fileProblem[reading.problem]
      : refusal !== null
        ? refusalText(texts.refused, refusal)
        : missing && reading === null && file === null
          ? texts.chooseFile
          : null;
  return (
    <fieldset
      aria-describedby={`${id}-hint${problem === null ? "" : ` ${id}-error`}`}
      className="flex min-w-0 flex-col gap-2"
      data-testid="workflow-file"
    >
      <legend className="pb-1 text-label">{texts.file}</legend>
      <input
        ref={input}
        type="file"
        accept="application/json,.json"
        hidden
        tabIndex={-1}
        aria-hidden="true"
        disabled={disabled}
        onChange={(event) => {
          const chosen = event.target.files?.[0];
          // The same file can then be chosen once more.
          event.target.value = "";
          onChoose(chosen ?? null);
        }}
        data-testid="workflow-file-input"
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          aria-invalid={problem === null ? undefined : true}
          onClick={() => input.current?.click()}
          data-testid="workflow-file-choose"
        >
          <FileUp aria-hidden="true" />
          {file === null ? texts.pickFile : texts.pickAnother}
        </Button>
        {file !== null && (
          <span className="min-w-0 truncate text-caption" data-testid="workflow-file-chosen">
            {file.name}
          </span>
        )}
      </div>
      <p id={`${id}-hint`} className="text-caption text-muted">
        {texts.fileHint({ kilobytes: KILOBYTES })}
      </p>
      {file !== null && reading === null && (
        <p role="status" className="text-caption text-muted" data-testid="workflow-file-reading">
          {texts.fileReading}
        </p>
      )}
      {problem !== null && (
        <p
          id={`${id}-error`}
          role="alert"
          className="text-caption text-danger"
          data-testid="workflow-file-error"
          data-problem={reading !== null && !reading.ok ? reading.problem : (refusal?.kind ?? "missing")}
        >
          {problem}
        </p>
      )}
      {reading?.ok === true && <WorkflowFilePreview preview={reading.preview} />}
    </fieldset>
  );
}

type RefusalTexts = ReturnType<typeof useMessages>["workflows"]["form"]["refused"];

// What the server refused of a source, in a sentence.
export function refusalText(texts: RefusalTexts, refusal: SourceRefusal): string {
  switch (refusal.kind) {
    case "too_long":
      return texts.tooLong({ kilobytes: KILOBYTES });
    case "step":
      return texts.step({ type: refusal.type });
    case "trigger":
      return texts.trigger({ kind: refusal.type });
    case "field":
      return texts.field({ field: refusedPlace(refusal.field, texts.place) });
    case "draft":
      return texts.draft({ field: refusedPlace(refusal.field, texts.place) });
    case "draft_too_long":
      return texts.draftTooLong;
    default:
      return texts[refusal.kind];
  }
}
