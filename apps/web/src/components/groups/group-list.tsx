import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useRef, useState } from "react";
import { FormDialog } from "@/components/form/form-dialog";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { Button } from "@/components/ui/button";
import { can, canManageGroup } from "@/lib/permissions";
import { groupQueries } from "@/lib/queries/groups";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { CreateGroupForm } from "./create-group-form";
import { EditGroupForm } from "./edit-group-form";
import { GroupMembers } from "./group-members";
import { GroupRow } from "./group-row";
import { useGroupActions } from "./use-group-actions";

// The groups of a Space, visible to every member with their members. Whoever may creates groups here, and whoever
// manages a group changes it, deletes it and decides who belongs to it.
export function GroupList({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.groups;
  const query = useQuery(groupQueries.list(space.id));
  const actions = useGroupActions(space);
  const [creating, setCreating] = useState(false);
  // The dialogs follow the group in the list by its ID: they show its current state and close when it is gone.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [membersId, setMembersId] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const mayCreate = can(space, "groups.create");
  const manages = (createdBy: string) => canManageGroup(space, createdBy);

  const groups = query.data?.items ?? [];
  const editing = groups.find((group) => group.id === editingId);
  const showing = groups.find((group) => group.id === membersId);

  return (
    <div ref={area} tabIndex={-1} className="flex flex-col gap-4" data-testid="group-area">
      {mayCreate && (
        <div>
          <Button onClick={() => setCreating(true)} data-testid="group-create">
            <Plus aria-hidden="true" />
            {texts.create.open}
          </Button>
        </div>
      )}
      {query.isPending ? (
        <p role="status" className="text-muted" data-testid="groups-pending">
          {messages.loading}
        </p>
      ) : query.data === undefined ? (
        <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          {query.isError && <ErrorNote error={query.error} testId="groups-error" />}
          {groups.length === 0 ? (
            <p className="rounded-surface border border-border p-4 text-center text-muted" data-testid="groups-empty">
              {texts.empty}
            </p>
          ) : (
            <ul
              aria-label={texts.list}
              className="flex flex-col divide-y divide-border rounded-surface border border-border"
              aria-busy={actions.busy}
              data-testid="group-list"
            >
              {groups.map((group) => (
                <GroupRow
                  key={group.id}
                  group={group}
                  manages={manages(group.createdBy)}
                  busy={actions.busy}
                  onMembers={() => setMembersId(group.id)}
                  onEdit={() => setEditingId(group.id)}
                  onDelete={() => actions.remove(group)}
                />
              ))}
            </ul>
          )}
        </>
      )}
      <FormDialog
        open={creating}
        onOpenChange={setCreating}
        title={texts.create.title}
        description={texts.create.description}
        size="xl"
        testId="create-group-dialog"
        // Members can lose the right to create groups while the dialog is open (membersMayManageGroups).
        fallbackFocus={() => area.current}
      >
        <CreateGroupForm space={space} />
      </FormDialog>
      <FormDialog
        open={editing !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            setEditingId(null);
          }
        }}
        title={editing === undefined ? "" : texts.edit.title({ handle: editing.handle })}
        description={texts.edit.description}
        size="xl"
        testId="edit-group-dialog"
        fallbackFocus={() => area.current}
      >
        {editing !== undefined && <EditGroupForm space={space} group={editing} />}
      </FormDialog>
      <FormDialog
        open={showing !== undefined}
        onOpenChange={(open) => {
          if (!open) {
            setMembersId(null);
          }
        }}
        title={showing === undefined ? "" : texts.members.title({ handle: showing.handle })}
        description={texts.members.description}
        size="xl"
        testId="group-members-dialog"
        fallbackFocus={() => area.current}
      >
        {showing !== undefined && <GroupMembers space={space} group={showing} manages={manages(showing.createdBy)} />}
      </FormDialog>
    </div>
  );
}
