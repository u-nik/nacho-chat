import { Notice } from "@/components/layout/notice";
import { useMessages } from "@/messages";

// Steht an der Stelle des Eingabefelds: Ein archivierter Channel nimmt keine Nachrichten mehr an.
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
