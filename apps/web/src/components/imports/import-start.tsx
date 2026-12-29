import { FileUp } from "lucide-react";
import { useId, useRef, useState } from "react";
import { ErrorNote } from "@/components/layout/error-note";
import { Section } from "@/components/layout/section";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { formatFileSize } from "@/lib/files";
import { type ArchiveProblem, archiveProblem } from "@/lib/imports";
import { textWith } from "@/lib/texts";
import { useLocale, useMessages } from "@/messages";
import { useImportUpload } from "./use-import-upload";

// The way to an import (3.34): how to get the export from Slack, what comes along, and the file. Choosing it starts the
// upload; nothing appears in the Space before the owner has chosen from what is in it.
export function ImportStart({ spaceId }: { spaceId: string }) {
  const texts = useMessages().imports.start;
  const locale = useLocale();
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const { upload, start } = useImportUpload(spaceId);
  const [problem, setProblem] = useState<ArchiveProblem | null>(null);
  // The server has not answered yet to the registration of the last file.
  const registering = upload !== null && upload.error === null;
  // Why the server refused to begin one. What went wrong with an import it had begun is over with that import: it stands
  // above, or ended without this tab.
  const refusal = upload !== null && upload.importId === null ? upload.error : null;
  const size = formatFileSize(locale, LIMITS.importSize);
  return (
    <Section title={texts.title} description={texts.text} testId="import-start">
      <div className="flex flex-col gap-2">
        <h3 className="text-label">{texts.steps}</h3>
        <ol className="flex list-decimal flex-col gap-2 pl-6">
          <li>{texts.slack}</li>
          <li>{texts.range}</li>
          <li>{texts.download}</li>
        </ol>
      </div>
      <p>{texts.scope}</p>
      {refusal !== null && <ErrorNote error={refusal} testId="import-start-error" />}
      <fieldset
        aria-describedby={`${id}-hint${problem === null ? "" : ` ${id}-error`}`}
        className="flex min-w-0 flex-col gap-2"
      >
        <legend className="pb-1 text-label">{texts.file}</legend>
        <input
          ref={input}
          type="file"
          accept="application/zip,.zip"
          hidden
          tabIndex={-1}
          aria-hidden="true"
          disabled={registering}
          onChange={(event) => {
            const archive = event.target.files?.[0];
            // The same file can then be chosen once more.
            event.target.value = "";
            if (archive === undefined) {
              return;
            }
            const found = archiveProblem(archive.name, archive.size);
            setProblem(found);
            if (found === null) {
              start(archive);
            }
          }}
          data-testid="import-file-input"
        />
        <div>
          <Button
            disabled={registering}
            aria-invalid={problem === null ? undefined : true}
            onClick={() => input.current?.click()}
            data-testid="import-choose"
          >
            <FileUp aria-hidden="true" />
            {texts.choose}
          </Button>
        </div>
        <p id={`${id}-hint`} className="text-caption text-muted">
          {texts.hint({ size, perDay: LIMITS.importsPerSpaceAndDay, keptDays: LIMITS.importArchiveDays })}
        </p>
        {problem !== null && (
          <p
            id={`${id}-error`}
            role="alert"
            className="text-caption text-danger"
            data-testid="import-file-error"
            data-problem={problem}
          >
            {textWith(texts.problems[problem], { size })}
          </p>
        )}
      </fieldset>
    </Section>
  );
}
