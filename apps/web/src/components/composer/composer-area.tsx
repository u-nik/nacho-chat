import { useRef } from "react";
import { ArchivedNotice } from "@/components/conversation/archived-notice";
import { useFocusHandover } from "@/components/layout/use-focus-handover";
import type { EditLast } from "@/lib/composer";
import { hasComposer } from "@/lib/posting";
import type { Conversation, Space } from "@/types";
import { Composer } from "./composer";
import { PostingNotice } from "./posting-notice";

interface ComposerAreaProps {
  space: Space;
  conversation: Conversation;
  // The thread that is replied in; without it, the conversation.
  threadRootId?: string | null;
  onEditLast: EditLast;
}

// What stands below a history or a thread: the composer or, in its place, why there is none. Who may post can change
// while somebody writes (3.5), and the channel can be archived: whichever goes away with focus inside it hands focus on
// to what stands there next. The keys keep the two apart: in one element they would share, the field is gone before that
// element is asked for focus.
export function ComposerArea({ space, conversation, threadRootId = null, onEditLast }: ComposerAreaProps) {
  const archived = conversation.archivedAt !== null;
  const writable = hasComposer(conversation, threadRootId !== null);
  const area = useRef<HTMLDivElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  const composerRef = useFocusHandover(writable, archived ? area : notice);
  const noticeRef = useFocusHandover(!archived && !writable, area);
  return (
    <div ref={area} tabIndex={-1} className="flex shrink-0 flex-col" data-testid="composer-area">
      {writable ? (
        <div key="composer" ref={composerRef} className="contents">
          <Composer space={space} conversation={conversation} threadRootId={threadRootId} onEditLast={onEditLast} />
        </div>
      ) : archived ? (
        <ArchivedNotice />
      ) : (
        <div key="notice" ref={noticeRef} className="contents">
          <PostingNotice ref={notice} space={space} conversation={conversation} threadRootId={threadRootId} />
        </div>
      )}
    </div>
  );
}
