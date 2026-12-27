import { useInfiniteQuery } from "@tanstack/react-query";
import { Copy, Megaphone } from "lucide-react";
import { type Ref, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { Notice } from "@/components/layout/notice";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { readDraft } from "@/lib/message-drafts";
import { canReply, namedPosters } from "@/lib/posting";
import { conversationQueries } from "@/lib/queries/conversations";
import { useMessages } from "@/messages";
import type { Conversation, Space } from "@/types";
import { TypingNotice } from "./typing-notice";

interface PostingNoticeProps {
  // Takes focus when the composer goes away under whoever is writing.
  ref: Ref<HTMLDivElement>;
  space: Space;
  conversation: Conversation;
  threadRootId: string | null;
}

// Stands in place of the composer where only certain people may post (3.5): that it is so, who they are, and what the
// person had written here, to copy. The draft stays on the device and is back in the composer once they may post again.
export function PostingNotice({ ref, space, conversation, threadRootId }: PostingNoticeProps) {
  const messages = useMessages();
  const texts = messages.conversation.posting;
  const account = useSignedInAccount();
  const conversationId = conversation.id;
  const posters = useInfiniteQuery(conversationQueries.posters(space.id, conversationId));
  const [draft] = useState(
    () => readDraft(account.id, threadRootId === null ? conversationId : { conversationId, threadRootId }).text,
  );
  const field = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  const draftId = `${id}-draft`;
  // Until the names are there, or without them, the line alone says what matters.
  const { names, more } = namedPosters(posters.data?.pages.flatMap((page) => page.items) ?? [], posters.hasNextPage);
  const lines = [
    ...(names.length === 0 ? [] : [texts.who(names, more)]),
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
      <TypingNotice
        place={{ spaceId: space.id, conversationId, threadRootId }}
        ownMemberId={space.membership.memberId}
      />
      {/* biome-ignore lint/a11y/useSemanticElements: no fields to group, focus lands here so that the text is read out */}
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
              <div className="flex flex-col items-start gap-2" data-testid="posting-notice-draft">
                <Label htmlFor={draftId}>{texts.draft}</Label>
                <Textarea ref={field} id={draftId} readOnly value={draft} rows={2} data-testid="posting-notice-text" />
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
