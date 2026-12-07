import { Download } from "lucide-react";
import { ErrorNote } from "@/components/layout/error-note";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import { type ExportTarget, useExportDownload } from "./use-export-download";

interface ExportButtonProps {
  target: ExportTarget;
  label: string;
  testId: string;
}

// Lädt einen Export herunter; ein Fehler steht darunter.
export function ExportButton({ target, label, testId }: ExportButtonProps) {
  const messages = useMessages();
  const { start, busy, error } = useExportDownload(target);
  return (
    <div className="flex flex-col gap-3">
      <div>
        <Button variant="secondary" onClick={start} disabled={busy} aria-busy={busy} data-testid={testId}>
          <Download aria-hidden="true" />
          {busy ? messages.common.exporting : label}
        </Button>
      </div>
      {error !== null && (
        <ErrorNote
          error={error}
          testId={`${testId}-error`}
          overrides={{ rate_limited: messages.common.exportsLimited }}
        />
      )}
    </div>
  );
}
