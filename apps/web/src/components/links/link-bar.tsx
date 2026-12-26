import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { FocusKeeper } from "@/components/layout/focus-keeper";
import { useListDrop } from "@/components/layout/use-list-drop";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { alert } from "@/lib/alertdialog";
import { dropMark } from "@/lib/channel-groups";
import { useMessages } from "@/messages";
import type { Conversation, ConversationLink, Space } from "@/types";
import { CreateLinkDialog } from "./create-link-dialog";
import { EditLinkForm } from "./edit-link-form";
import { LINK_TYPE, LinkEntry } from "./link-entry";
import { useConversationLinks, useLinkActions } from "./use-conversation-links";

interface LinkBarProps {
  space: Space;
  conversation: Conversation;
}

// The links of a conversation in a row below its header (specification 3.33); without links there is no row, and the
// conversation's menu adds the first one. The row scrolls sideways when they do not fit; "Add link" stays in view.
export function LinkBar({ space, conversation }: LinkBarProps) {
  const messages = useMessages();
  const texts = messages.conversationLinks;
  const { links, failed, retry, writable, full } = useConversationLinks(space, conversation);
  const { move, remove } = useLinkActions(space, conversation);
  const [adding, setAdding] = useState(false);
  // The link as it was when its dialog opened: it stays if somebody else removes the link meanwhile, and saving says so.
  const [editing, setEditing] = useState<ConversationLink | null>(null);
  const region = useRef<HTMLElement>(null);
  const drop = useListDrop(
    LINK_TYPE,
    "row",
    links.map((link) => link.id),
    (linkId, position) => {
      const link = links.find((entry) => entry.id === linkId);
      if (link !== undefined && links[position]?.id !== linkId) {
        move(link, position);
      }
    },
  );
  const confirmRemove = async (link: ConversationLink) => {
    const confirmed = await alert({
      title: texts.confirmRemove.title(link.title),
      description: texts.confirmRemove.text,
      confirm: texts.confirmRemove.confirm,
      tone: "danger",
    });
    if (confirmed) {
      remove(link);
    }
  };
  const edited = editing === null ? null : (links.find((link) => link.id === editing.id) ?? editing);

  return (
    <>
      {/* It stays without links: focus then waits here, below the header, when the last one is removed. */}
      <FocusKeeper className="shrink-0">
        {failed ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-1 md:px-6">
            <p role="alert" className="text-caption" data-testid="links-error">
              {texts.failed}
            </p>
            <Button variant="outline" size="sm" onClick={retry} data-testid="links-retry">
              {messages.errorView.retry}
            </Button>
          </div>
        ) : (
          links.length > 0 && (
            <nav
              ref={region}
              tabIndex={-1}
              aria-label={texts.label}
              className="flex items-center gap-1 border-b border-border px-2 md:px-4"
              data-testid="links"
            >
              {/* The padding leaves room for the focus ring, which the scrolling row would clip. */}
              <ul className="flex min-w-0 items-center overflow-x-auto p-1" data-testid="link-list" {...drop.handlers}>
                {links.map((link, index) => (
                  <LinkEntry
                    key={link.id}
                    link={link}
                    index={index}
                    count={links.length}
                    writable={writable}
                    mark={dropMark(drop.insertion, index, links.length)}
                    onEdit={() => setEditing(link)}
                    onMove={(position) => move(link, position)}
                    onRemove={() => void confirmRemove(link)}
                  />
                ))}
              </ul>
              {writable && (
                <Button
                  variant="ghost"
                  size="icon"
                  disabled={full}
                  aria-label={full ? texts.limitReached(LIMITS.linksPerConversation) : texts.add}
                  title={texts.add}
                  className="shrink-0 text-muted hover:text-foreground"
                  onClick={() => setAdding(true)}
                  data-testid="link-add"
                >
                  <Plus aria-hidden="true" />
                </Button>
              )}
            </nav>
          )
        )}
      </FocusKeeper>
      <CreateLinkDialog
        spaceId={space.id}
        conversationId={conversation.id}
        open={adding}
        onOpenChange={setAdding}
        fallbackFocus={() => region.current}
      />
      <FormDialog
        open={edited !== null}
        onOpenChange={(open) => {
          if (!open) {
            setEditing(null);
          }
        }}
        title={texts.editTitle}
        description={texts.editDescription}
        testId="edit-link-dialog"
        fallbackFocus={() => region.current}
      >
        {edited !== null && <EditLinkForm spaceId={space.id} conversationId={conversation.id} link={edited} />}
      </FormDialog>
    </>
  );
}
