import { Section } from "@/components/layout/section";
import { Button } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { SpaceImport } from "@/types";
import { ImportProgress } from "./import-progress";
import { useCancelImport } from "./use-cancel-import";

interface ImportWorkingProps {
  spaceId: string;
  current: SpaceImport;
  phase: "checking" | "importing" | "cancelling";
}

// The server works on the import: it counts what is in the archive, writes the channels, or removes them again.
export function ImportWorking({ spaceId, current, phase }: ImportWorkingProps) {
  const messages = useMessages();
  const texts = messages.imports.working;
  const { cancel, busy } = useCancelImport(spaceId);
  return (
    <Section title={texts[phase].title} description={texts[phase].text} testId={`import-${phase}`}>
      <p className="text-label wrap-anywhere">{current.fileName}</p>
      {phase === "cancelling" ? (
        <p role="status" className="text-muted">
          {messages.loading}
        </p>
      ) : (
        <>
          <ImportProgress
            label={texts[phase].title}
            percent={current.progress}
            text={texts.progress({ percent: current.progress })}
          />
          <div>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => cancel(current)}
              data-testid="import-cancel"
            >
              {messages.imports.cancel.button}
            </Button>
          </div>
        </>
      )}
    </Section>
  );
}
