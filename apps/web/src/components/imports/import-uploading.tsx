import { Notice } from "@/components/layout/notice";
import { Section } from "@/components/layout/section";
import { Button } from "@/components/ui/button";
import { describeError } from "@/lib/api/errors";
import { memberLabel } from "@/lib/members";
import { useMessages } from "@/messages";
import type { SpaceImport } from "@/types";
import { ImportProgress } from "./import-progress";
import { useCancelImport } from "./use-cancel-import";
import { useImportUpload } from "./use-import-upload";

// An import whose archive is awaited: this tab uploads it, or tried to, or it is somebody else's.
export function ImportUploading({ spaceId, current }: { spaceId: string; current: SpaceImport }) {
  const messages = useMessages();
  const texts = messages.imports.upload;
  const { upload, retry } = useImportUpload(spaceId);
  const { cancel, busy } = useCancelImport(spaceId);
  const cancelButton = (
    <Button variant="secondary" size="sm" disabled={busy} onClick={() => cancel(current)} data-testid="import-cancel">
      {messages.imports.cancel.button}
    </Button>
  );
  if (upload === null || upload.importId !== current.id) {
    return (
      <Notice title={texts.elsewhere.title} actions={cancelButton} testId="import-elsewhere">
        {texts.elsewhere.text({ name: memberLabel(current.startedBy, messages.members.deletedAccount) })}
      </Notice>
    );
  }
  if (upload.error !== null) {
    const failure = describeError(upload.error, messages.errors);
    return (
      <Notice
        tone="warning"
        role="alert"
        title={texts.failed({ reason: failure.title })}
        actions={
          <>
            <Button size="sm" disabled={busy} onClick={retry} data-testid="import-upload-retry">
              {texts.retry}
            </Button>
            {cancelButton}
          </>
        }
        testId="import-upload-failed"
      >
        {current.fileName}
        {failure.requestId !== "" && <p>{messages.errorView.reference({ requestId: failure.requestId })}</p>}
      </Notice>
    );
  }
  const percent = Math.floor(upload.share * 100);
  return (
    <Section title={texts.title} description={texts.text} testId="import-uploading">
      <p className="text-label wrap-anywhere">{current.fileName}</p>
      <ImportProgress
        label={texts.title}
        percent={percent}
        text={upload.arrived ? texts.confirming : texts.progress({ percent })}
      />
      <div>{cancelButton}</div>
    </Section>
  );
}
