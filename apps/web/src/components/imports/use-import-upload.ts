import { useQueryClient } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { uploadFile } from "@/lib/files";
import {
  changeImportUpload,
  dropImportUpload,
  type ImportUpload,
  putImportUpload,
  runningImportUploads,
  useImportUploadStore,
} from "@/lib/import-upload";
import { putImport, reloadImports } from "@/lib/queries/imports";

interface ImportUploading {
  // What this tab uploads for the Space, or tried to; null if nothing.
  upload: ImportUpload | null;
  start: (archive: File) => void;
  // After a failure, with the file the tab still holds.
  retry: () => void;
}

// The export of a Slack workspace on its way (3.34): register the import, upload the file to the object storage,
// confirm. As with the files of a composer, the state lives in the store and not here, so that an upload keeps running
// while the person looks at something else.
export function useImportUpload(spaceId: string): ImportUploading {
  const queryClient = useQueryClient();
  const upload = useImportUploadStore((state) => state.uploads[spaceId] ?? null);
  const register = $api.useMutation("post", "/api/v1/spaces/{spaceId}/imports");
  const confirm = $api.useMutation("put", "/api/v1/spaces/{spaceId}/imports/{importId}/completion");
  const cancel = $api.useMutation("put", "/api/v1/spaces/{spaceId}/imports/{importId}/cancellation");

  // Runs to the end even if the page is no longer shown: it writes only to the store and the cache.
  const run = async (content: File, previous: ImportUpload | null) => {
    const abort = new AbortController();
    runningImportUploads.set(spaceId, { content, abort });
    let importId = previous?.importId ?? null;
    // The archive has arrived, and only its confirmation did not get through: a gigabyte is not sent twice for that.
    const arrived = previous?.arrived === true && !hasErrorCode(previous.error, "upload_incomplete");
    putImportUpload(spaceId, { importId, name: content.name, share: arrived ? 1 : 0, arrived, error: null });
    try {
      if (!arrived) {
        // The address of the first attempt takes nothing once its time is over: a new attempt is a new import.
        if (importId !== null) {
          await cancel.mutateAsync({ params: { path: { spaceId, importId } } });
          importId = null;
          changeImportUpload(spaceId, { importId });
        }
        const registered = await register.mutateAsync({
          params: { path: { spaceId } },
          body: { name: content.name, size: content.size },
        });
        importId = registered.import.id;
        changeImportUpload(spaceId, { importId });
        await putImport(queryClient, spaceId, registered.import);
        await uploadFile(registered.upload, content, (share) => changeImportUpload(spaceId, { share }), abort.signal);
        changeImportUpload(spaceId, { share: 1, arrived: true });
      }
      if (importId === null) {
        return;
      }
      const confirmed = await confirm.mutateAsync({ params: { path: { spaceId, importId } } });
      dropImportUpload(spaceId);
      await putImport(queryClient, spaceId, confirmed);
    } catch (error) {
      if (!abort.signal.aborted) {
        changeImportUpload(spaceId, { error });
        // Somebody else may have begun or cancelled one meanwhile.
        reloadImports(queryClient, spaceId);
      }
    }
  };

  return {
    upload,
    start: (archive) => void run(archive, null),
    retry: () => {
      const content = runningImportUploads.get(spaceId)?.content;
      if (content !== undefined && upload !== null && upload.error !== null) {
        void run(content, upload);
      }
    },
  };
}
