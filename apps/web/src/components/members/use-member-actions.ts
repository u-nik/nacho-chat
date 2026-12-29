import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { alert, alertWithChoice } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { removeListItem, replaceListItem } from "@/lib/lists";
import { memberLabel, revokesInvitationsAtFirst, withConsequence } from "@/lib/members";
import { reportMutationError } from "@/lib/queries/client";
import { invitationQueries } from "@/lib/queries/invitations";
import { memberQueries } from "@/lib/queries/members";
import { roleQueries } from "@/lib/queries/roles";
import { spaceQueries } from "@/lib/queries/spaces";
import { isDemotion, permissionsOf, type RoleChoice, roleChange, roleKey } from "@/lib/roles";
import { withoutSpace, withSpaceChange } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Member, Space, SpaceRole } from "@/types";

export interface MemberActionHandlers {
  changeRole: (member: Member, role: RoleChoice) => void;
  setStatus: (member: Member, status: "active" | "deactivated") => void;
  remove: (member: Member) => void;
  leave: (member: Member) => void;
  // While an action is running, all rows are disabled.
  busy: boolean;
}

const MEMBER_PATH = "/api/v1/spaces/{spaceId}/members/{memberId}";

// The actions on the rows of the member list, which shows only one role with `filter` (lib/roles.ts, roleKey). `roles`:
// those of the Space, as far as they are loaded. The server decides what is allowed; errors appear as a toast.
export function useMemberActions(
  space: Space,
  roles: readonly SpaceRole[] | undefined,
  filter?: string,
): MemberActionHandlers {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const texts = messages.members;
  const target = (member: Member) => ({ params: { path: { spaceId: space.id, memberId: member.id } } });
  const nameOf = (member: Member) => memberLabel(member, texts.deletedAccount);
  const roleNameOf = (held: Pick<Member, "role" | "customRole">) => held.customRole?.name ?? messages.roles[held.role];

  // The lookup before a confirmation (current) runs once at a time: another click meanwhile does nothing. It does not
  // disable the rows, because the menu hands focus back to its button as it closes, and the confirmation returns it
  // there. If the page shows another Space or none by the time it ends, it asks nothing.
  const lookup = useRef(false);
  const shown = useRef<string | undefined>(space.id);
  useEffect(() => {
    shown.current = space.id;
    return () => {
      shown.current = undefined;
    };
  }, [space.id]);

  const membersKey = memberQueries.list(space.id).queryKey;
  const shownKey = memberQueries.list(space.id, filter).queryKey;
  const spacesKey = spaceQueries.list().queryKey;

  // Reconciles what a response does not carry (such as the end date of a guest, which only some see), and after an error
  // shows the server's state. The key covers the lists by role as well: one of them gains whoever got its role, while a
  // response can only replace or remove a row it already has. The roles count who has them.
  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: membersKey });
    void queryClient.invalidateQueries({ queryKey: roleQueries.list(space.id).queryKey });
    void queryClient.invalidateQueries({ queryKey: spacesKey });
  };

  // The response is the new state of the row; on the person's own entry it also changes the role in the list of Spaces and
  // what it allows. Whoever has another role now leaves the list of those with the one before.
  const adopt = (member: Member) => {
    queryClient.setQueryData(membersKey, (list) => replaceListItem(list, member));
    if (filter !== undefined) {
      queryClient.setQueryData(shownKey, (list) =>
        roleKey(member) === filter ? replaceListItem(list, member) : removeListItem(list, member.id),
      );
    }
    if (member.id === space.membership.memberId) {
      const allowed = permissionsOf(member, space.settings, roles);
      queryClient.setQueryData(spacesKey, (list) =>
        withSpaceChange(list, space.id, (entry) => ({
          ...entry,
          membership: {
            ...entry.membership,
            role: member.role,
            ...(allowed === null ? {} : { permissions: [...allowed] }),
          },
        })),
      );
    }
    reload();
  };

  const role = $api.useMutation("patch", MEMBER_PATH, {
    meta: { errorToast: texts.roleFailed },
    onSuccess: (member) => {
      adopt(member);
      toast.success(texts.roleChanged({ name: nameOf(member), role: roleNameOf(member) }), {
        testId: "toast-role-changed",
      });
    },
    onError: reload,
  });

  const status = $api.useMutation("patch", MEMBER_PATH, {
    meta: { errorToast: texts.statusFailed },
    onSuccess: (member) => {
      adopt(member);
      const text = member.status === "active" ? texts.activated : texts.deactivated;
      toast.success(text({ name: nameOf(member) }), { testId: "toast-status-changed" });
    },
    onError: reload,
  });

  const removal = $api.useMutation("delete", MEMBER_PATH, {
    meta: { errorToast: texts.removeFailed },
    onSuccess: (_nothing, variables) => {
      queryClient.setQueryData(membersKey, (list) => removeListItem(list, variables.params.path.memberId));
      queryClient.setQueryData(shownKey, (list) => removeListItem(list, variables.params.path.memberId));
      reload();
      if (variables.params.query?.revokeInvitations === true) {
        void queryClient.invalidateQueries({ queryKey: invitationQueries.list(space.id).queryKey });
      }
      toast.success(texts.removed, { testId: "toast-member-removed" });
    },
    onError: reload,
  });

  const departure = $api.useMutation("delete", MEMBER_PATH, {
    meta: { errorToast: texts.leaveFailed },
    onSuccess: async () => {
      // First out of the list, then to the start page: it decides from the list where to go.
      queryClient.setQueryData(spacesKey, (list) => withoutSpace(list, space.id));
      await navigate({ to: "/" });
      toast.success(texts.left({ space: space.name }), { testId: "toast-space-left" });
      void queryClient.invalidateQueries({ queryKey: spacesKey });
    },
    onError: reload,
  });

  const busy = role.isPending || status.isPending || removal.isPending || departure.isPending || departure.isSuccess;

  // The member as the server sees them now, with how many private channels go along with them or are left without an
  // active member, and how many open invitations they created: the confirmation says so before anyone goes. If it cannot
  // be read, nothing is asked and nothing happens; the error appears under the action's title. It is not retried:
  // whoever clicked waits for the answer.
  const current = async (member: Member, failed: string): Promise<Member | undefined> => {
    if (lookup.current) {
      return undefined;
    }
    lookup.current = true;
    const spaceId = space.id;
    try {
      const fresh = await queryClient.fetchQuery({
        ...memberQueries.one(spaceId, member.id),
        staleTime: 0,
        retry: false,
        networkMode: "always",
      });
      return shown.current === spaceId ? fresh : undefined;
    } catch (error) {
      if (shown.current === spaceId) {
        reportMutationError(failed, error);
        reload();
      }
      return undefined;
    } finally {
      lookup.current = false;
    }
  };

  return {
    changeRole: async (member, next) => {
      if (busy || next.lock !== null || next.key === roleKey(member)) {
        return;
      }
      // Whoever becomes a guest leaves the main channel and from then on sees only their own conversations.
      if (next.role === "guest") {
        const confirmed = await alert({
          title: texts.confirmGuest.title({ name: nameOf(member) }),
          description: texts.confirmGuest.text,
          confirm: texts.confirmGuest.confirm,
          tone: "danger",
        });
        if (!confirmed) {
          return;
        }
      } else if (member.id === space.membership.memberId && isDemotion(space, next, roles)) {
        // Whoever demotes themselves cannot undo that themselves.
        const confirmed = await alert({
          title: texts.confirmDemote.title({ role: roleNameOf(next) }),
          description: texts.confirmDemote.text,
          confirm: texts.confirmDemote.confirm,
          tone: "danger",
        });
        if (!confirmed) {
          return;
        }
      }
      role.mutate({ ...target(member), body: roleChange(next) });
    },
    setStatus: async (member, next) => {
      if (busy) {
        return;
      }
      // Reactivating can be undone and asks nothing; so can deactivating, unless it leaves private channels without an
      // active member.
      if (next === "deactivated") {
        const fresh = await current(member, texts.statusFailed);
        if (fresh === undefined) {
          return;
        }
        const count = fresh.privateChannelsAsOnlyActiveMember ?? 0;
        if (count > 0) {
          const confirmed = await alert({
            title: texts.confirmDeactivate.title({ name: nameOf(member) }),
            description: withConsequence(texts.confirmDeactivate.text, count, texts.confirmDeactivate.privateChannels),
            confirm: texts.confirmDeactivate.confirm,
            tone: "danger",
          });
          if (!confirmed) {
            return;
          }
        }
      }
      status.mutate({ ...target(member), body: { status: next } });
    },
    remove: async (member) => {
      const fresh = await current(member, texts.removeFailed);
      if (fresh === undefined) {
        return;
      }
      const question = {
        title: texts.confirmRemove.title({ name: nameOf(member) }),
        description: withConsequence(
          texts.confirmRemove.text,
          fresh.privateChannelsAsOnlyMember,
          texts.confirmRemove.privateChannels,
        ),
        confirm: texts.confirmRemove.confirm,
        tone: "danger" as const,
      };
      // Without a number (a server that does not count yet) there is nothing to offer.
      const invitations = fresh.openInvitations ?? 0;
      if (invitations === 0) {
        if (await alert(question)) {
          removal.mutate(target(member));
        }
        return;
      }
      const revokeInvitations = await alertWithChoice(question, {
        label: texts.confirmRemove.invitations({ count: invitations }),
        checked: revokesInvitationsAtFirst(permissionsOf(fresh, space.settings, roles)),
      });
      if (revokeInvitations !== null) {
        removal.mutate({ params: { ...target(member).params, query: { revokeInvitations } } });
      }
    },
    leave: async (member) => {
      const fresh = await current(member, texts.leaveFailed);
      if (fresh === undefined) {
        return;
      }
      const confirmed = await alert({
        title: texts.confirmLeave.title({ space: space.name }),
        description: withConsequence(
          texts.confirmLeave.text,
          fresh.privateChannelsAsOnlyMember,
          texts.confirmLeave.privateChannels,
        ),
        confirm: texts.confirmLeave.confirm,
        tone: "danger",
      });
      if (confirmed) {
        departure.mutate(target(member));
      }
    },
    busy,
  };
}
