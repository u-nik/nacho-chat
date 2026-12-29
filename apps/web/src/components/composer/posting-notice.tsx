import { useInfiniteQuery } from "@tanstack/react-query";
import { Copy, Megaphone } from "lucide-react";
import { type RefObject, useId, useRef, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { FilesElsewhere } from "@/components/drafts/files-elsewhere";
import { useDraftSync } from "@/components/drafts/use-draft-sync";
import { Notice } from "@/components/layout/notice";
import { useFocusHandover } from "@/components/layout/use-focus-handover";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatList } from "@/lib/format";
import { canReply, namedPosters } from "@/lib/posting";
import { conversationQueries } from "@/lib/queries/conversations";
import { useLocale, useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { TypingNotice } from "./typing-notice";

interface PostingNoticeProps {
  // Takes focus when the composer goes away under whoever is writing.
  ref: RefObject<HTMLDivElement | null>;
  space: Space;
  conversation: Conversation;
  threadRootId: string | null;
}

// Stands in place of the composer where only certain people may post (3.5): that it is so, who they are, and what the
// person had written here, to copy. That is their draft (3.7): it is on all their devices, and back in the composer once
// they may post again.
export function PostingNotice({ ref, space, conversation, threadRootId }: PostingNoticeProps) {
  const messages = useMessages();
  const locale = useLocale();
  const texts = messages.conversation.posting;
  const conversationId = conversation.id;
  const posters = useInfiniteQuery(conversationQueries.posters(space.id, conversationId));
  const drafts = useDraftSync();
  const place = { spaceId: space.id, conversationId, threadRootId };
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.draft(place).text);
  const filesElsewhere = useSyncExternalStore(drafts.subscribe, () => drafts.filesElsewhere(place));
  // Sent or deleted on another device, the text goes away under whoever is copying it.
  const draftRef = useFocusHandover(draft !== "", ref);
  const field = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const draftId = `${id}-draft`;
  // Until the names are there, or without them, the line alone says what matters.
  const { names, more } = namedPosters(posters.data?.pages.flatMap((page) => page.items) ?? [], posters.hasNextPage);
  const lines = [
    ...(names.length === 0 ? [] : [texts.who({ names: formatList(locale, more ? [...names, texts.others] : names) })]),
    ...(threadRootId === null && canReply(conversation) ? [texts.reply] : []),
  ];

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(draft);
      toast.success(messages.message.textCopied, { testId: "toast-draft-copied" });
    } catch {
      // Without permission for the clipboard, copying by hand remains: the text is already selected for that.
      field.current?.select();
      toast.error(messages.message.copyTextFailed, { testId: "toast-draft-copy-failed" });
    }
  };

  return (
    <div className="flex shrink-0 flex-col px-4 pt-1 pb-4 md:px-6 md:pb-6">
      <TypingNotice place={place} ownMemberId={space.membership.memberId} />
      {/* A group without fields: focus lands here, so that the text is read out. */}
      <div
        ref={ref}
        role="group"
        aria-label={texts.restricted}
        tabIndex={-1}
        className="rounded-control"
        data-testid="posting-notice"
        data-settled={!posters.isPending}
      >
        <Notice icon={Megaphone} title={texts.restricted}>
          <div className="flex flex-col gap-3">
            {lines.length > 0 && <p data-testid="posting-notice-who">{lines.join(" ")}</p>}
            {draft !== "" && (
              <div ref={draftRef} className="flex flex-col items-start gap-2" data-testid="posting-notice-draft">
                <Label htmlFor={draftId}>{texts.draft}</Label>
                <Textarea ref={field} id={draftId} readOnly value={draft} rows={2} data-testid="posting-notice-text" />
                <FilesElsewhere count={filesElsewhere} />
                <Button variant="secondary" size="sm" onClick={copy} data-testid="posting-notice-copy">
                  <Copy aria-hidden="true" />
                  {texts.copyDraft}
                </Button>
              </div>
            )}
          </div>
        </Notice>
      </div>
    </div>
  );
}
