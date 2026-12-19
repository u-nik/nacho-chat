import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { canAddEmoji, canRemoveEmoji } from "@/lib/permissions";
import { customEmojiQueries } from "@/lib/queries/custom-emoji";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { AddCustomEmojiForm } from "./add-custom-emoji-form";
import { CustomEmojiRow } from "./custom-emoji-row";
import { useCustomEmojiActions } from "./use-custom-emoji-actions";

// The emoji of a Space (3.28), for everyone in it to use: whoever may adds one here, and whoever added one, an owner or
// an admin removes it.
export function CustomEmojiList({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.customEmoji;
  const query = useQuery(customEmojiQueries.list(space.id));
  const actions = useCustomEmojiActions(space);
  const [adding, setAdding] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const mayAdd = canAddEmoji(space.membership.role, space.settings);
  const emoji = query.data?.items ?? [];

  return (
    <div ref={area} tabIndex={-1} className="flex flex-col gap-4" data-testid="emoji-area">
      {mayAdd && (
        <div>
          <Button onClick={() => setAdding(true)} data-testid="emoji-add">
            <Plus aria-hidden="true" />
            {texts.add.open}
          </Button>
        </div>
      )}
      {query.isPending ? (
        <p role="status" className="text-muted" data-testid="emoji-pending">
          {messages.loading}
        </p>
      ) : query.data === undefined ? (
        <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          {query.isError && <ErrorNote error={query.error} testId="emoji-list-error" />}
          {emoji.length === 0 ? (
            <p className="rounded-surface border border-border p-4 text-center text-muted" data-testid="emoji-empty">
              {texts.empty}
            </p>
          ) : (
            <ul
              aria-label={texts.list}
              className="flex flex-col divide-y divide-border rounded-surface border border-border"
              aria-busy={actions.busy}
              data-testid="emoji-list"
            >
              {emoji.map((entry) => (
                <CustomEmojiRow
                  key={entry.id}
                  emoji={entry}
                  removable={canRemoveEmoji(space.membership, entry.createdBy)}
                  busy={actions.busy}
                  onRemove={() => actions.remove(entry)}
                />
              ))}
            </ul>
          )}
        </>
      )}
      <FormDialog
        open={adding}
        onOpenChange={setAdding}
        title={texts.add.title}
        description={texts.add.description}
        testId="add-emoji-dialog"
        // Members can lose the right to add emoji while the dialog is open (membersMayAddEmoji).
        fallbackFocus={() => area.current}
      >
        <AddCustomEmojiForm space={space} />
      </FormDialog>
    </div>
  );
}
