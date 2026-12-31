import { toast } from "sonner";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { alert } from "@/lib/alertdialog";
import { discardAttachments, useAttachmentStore } from "@/lib/attachment-store";
import { discardClip, hasPendingClip } from "@/lib/clip-recorder";
import type { ShownDraft } from "@/lib/draft-sync";
import { choose } from "@/lib/self-deleting-store";
import { useMessages } from "@/messages";
import { useDraftSync } from "./use-draft-sync";

interface DraftActions {
  copy: (entry: ShownDraft) => void;
  remove: (entry: ShownDraft) => Promise<void>;
}

// Copying and deleting, on the rows of the drafts. A deleted one is gone at once, with the files attached to it here and
// the clip that waits with it; the server follows, also after an interruption.
export function useDraftActions(): DraftActions {
  const messages = useMessages();
  const sync = useDraftSync();
  const { id: accountId } = useSignedInAccount();
  return {
    copy: ({ draft }) => {
      const texts = messages.message;
      const clipboard: Clipboard | undefined = navigator.clipboard;
      const refused = () =>
        toast.error(texts.copyTextFailed, { description: texts.copyRefused, testId: "toast-copy-failed" });
      if (clipboard === undefined) {
        refused();
        return;
      }
      clipboard
        .writeText(draft.text)
        .then(() => toast.success(texts.textCopied, { testId: "toast-text-copied" }), refused);
    },
    remove: async (entry) => {
      const { title, text, confirm } = messages.drafts.confirmDelete;
      const files = useAttachmentStore.getState().places[entry.key]?.items.length ?? 0;
      const clip = hasPendingClip(entry.key);
      const description = files > 0 ? (clip ? text.filesAndClip : text.files)({ files }) : clip ? text.clip : text.only;
      if (await alert({ title, description, confirm, tone: "danger" })) {
        discardAttachments(new Set([entry.key]));
        discardClip(entry.key);
        sync.erase(entry);
        choose(accountId, entry.key, null);
      }
    },
  };
}
