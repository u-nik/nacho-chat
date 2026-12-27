import { create } from "zustand";

// The export of a Slack workspace on its way into the object storage (docs/specification.md 3.34).
export interface ImportUpload {
  // null until the server has registered the import.
  importId: string | null;
  name: string;
  // From 0 to 1.
  share: number;
  // The archive is in the object storage; only the confirmation is missing.
  arrived: boolean;
  // Why it stopped; null while it runs.
  error: unknown;
}

interface ImportUploadStore {
  // Per Space, at most one: a Space has one import at a time.
  uploads: Record<string, ImportUpload>;
}

// In the memory of the tab: the upload keeps running while the person looks at something else, and writes only here.
// It does not survive a page reload; the import then waits for its archive until somebody cancels it.
export const useImportUploadStore = create<ImportUploadStore>(() => ({ uploads: {} }));

interface Running {
  content: File;
  abort: AbortController;
}

// The archive and the abort of its upload, per Space: nothing that React draws.
export const runningImportUploads = new Map<string, Running>();

export function putImportUpload(spaceId: string, upload: ImportUpload): void {
  useImportUploadStore.setState(({ uploads }) => ({ uploads: { ...uploads, [spaceId]: upload } }));
}

export function changeImportUpload(spaceId: string, change: Partial<ImportUpload>): void {
  const current = useImportUploadStore.getState().uploads[spaceId];
  if (current !== undefined) {
    putImportUpload(spaceId, { ...current, ...change });
  }
}

// Forgets the upload of a Space and aborts it if it is still running.
export function dropImportUpload(spaceId: string): void {
  runningImportUploads.get(spaceId)?.abort.abort();
  runningImportUploads.delete(spaceId);
  useImportUploadStore.setState(({ uploads }) => {
    const { [spaceId]: _gone, ...rest } = uploads;
    return { uploads: rest };
  });
}

// Whether an archive is on its way anywhere: reloading the page would break it off.
export function isImportUploading(): boolean {
  return Object.values(useImportUploadStore.getState().uploads).some((upload) => upload.error === null);
}

// Closing the tab breaks the upload off, whatever page it shows by then: the browser asks first.
function askBeforeUnload(event: BeforeUnloadEvent): void {
  event.preventDefault();
}

useImportUploadStore.subscribe(() => {
  if (isImportUploading()) {
    window.addEventListener("beforeunload", askBeforeUnload);
  } else {
    window.removeEventListener("beforeunload", askBeforeUnload);
  }
});
