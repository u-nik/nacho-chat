import { Notice } from "@/components/layout/notice";
import { useMessages } from "@/messages";

// Stands in place of the composer: an archived channel no longer accepts messages.
export function ArchivedNotice() {
  const texts = useMessages().conversation.archivedNotice;
  return (
    <div className="shrink-0 border-t border-border px-6 py-3">
      <Notice title={texts.title} testId="archived-notice">
        {texts.text}
      </Notice>
    </div>
  );
}
