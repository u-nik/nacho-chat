import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { removeListItem, replaceListItem } from "@/lib/lists";
import { memberLabel } from "@/lib/members";
import { isDemotion } from "@/lib/permissions";
import { memberQueries } from "@/lib/queries/members";
import { spaceQueries } from "@/lib/queries/spaces";
import { withoutSpace, withSpaceChange } from "@/lib/spaces";
import { useMessages } from "@/messages";
import type { Member, Role, Space } from "@/types";

export interface MemberActionHandlers {
  changeRole: (member: Member, role: Role) => void;
  setStatus: (member: Member, status: "active" | "deactivated") => void;
  remove: (member: Member) => void;
  leave: (member: Member) => void;
  // While an action is running, all rows are disabled.
  busy: boolean;
}

const MEMBER_PATH = "/api/v1/spaces/{spaceId}/members/{memberId}";

// The actions on the rows of the member list. The server decides what is allowed; errors appear as a toast.
export function useMemberActions(space: Space): MemberActionHandlers {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const texts = messages.members;
  const target = (member: Member) => ({ params: { path: { spaceId: space.id, memberId: member.id } } });
  const nameOf = (member: Member) => memberLabel(member, texts.deletedAccount);

  const membersKey = memberQueries.list(space.id).queryKey;
  const guestsKey = memberQueries.list(space.id, "guest").queryKey;
  const spacesKey = spaceQueries.list().queryKey;

  // Reconciles what a response does not carry (such as addresses that only admins see), and after an error shows the
  // server's state.
  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: membersKey });
    void queryClient.invalidateQueries({ queryKey: spacesKey });
  };

  // The response is the new state of the row; on the person's own entry it also changes the role in the list of Spaces.
  // Whoever is no longer a guest leaves the list of guests.
  const adopt = (member: Member) => {
    queryClient.setQueryData(membersKey, (list) => replaceListItem(list, member));
    queryClient.setQueryData(guestsKey, (list) =>
      member.role === "guest" ? replaceListItem(list, member) : removeListItem(list, member.id),
    );
    if (member.id === space.membership.memberId) {
      queryClient.setQueryData(spacesKey, (list) =>
        withSpaceChange(list, space.id, (entry) => ({
          ...entry,
          membership: { ...entry.membership, role: member.role },
        })),
      );
    }
    reload();
  };

  const role = $api.useMutation("patch", MEMBER_PATH, {
    meta: { errorToast: texts.roleFailed },
    onSuccess: (member) => {
      adopt(member);
      toast.success(texts.roleChanged(nameOf(member), messages.roles[member.role]), { testId: "toast-role-changed" });
    },
    onError: reload,
  });

  const status = $api.useMutation("patch", MEMBER_PATH, {
    meta: { errorToast: texts.statusFailed },
    onSuccess: (member) => {
      adopt(member);
      const text = member.status === "active" ? texts.activated : texts.deactivated;
      toast.success(text(nameOf(member)), { testId: "toast-status-changed" });
    },
    onError: reload,
  });

  const removal = $api.useMutation("delete", MEMBER_PATH, {
    meta: { errorToast: texts.removeFailed },
    onSuccess: (_nothing, variables) => {
      queryClient.setQueryData(membersKey, (list) => removeListItem(list, variables.params.path.memberId));
      queryClient.setQueryData(guestsKey, (list) => removeListItem(list, variables.params.path.memberId));
      reload();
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
      toast.success(texts.left(space.name), { testId: "toast-space-left" });
      void queryClient.invalidateQueries({ queryKey: spacesKey });
    },
    onError: reload,
  });

  const busy = role.isPending || status.isPending || removal.isPending || departure.isPending || departure.isSuccess;

  return {
    changeRole: async (member, next) => {
      if (busy || next === member.role) {
        return;
      }
      // Whoever becomes a guest leaves the main channel and from then on sees only their own conversations.
      if (next === "guest") {
        const confirmed = await alert({
          title: texts.confirmGuest.title(nameOf(member)),
          description: texts.confirmGuest.text,
          confirm: texts.confirmGuest.confirm,
          tone: "danger",
        });
        if (!confirmed) {
          return;
        }
      } else if (member.id === space.membership.memberId && isDemotion(member.role, next)) {
        // Whoever demotes themselves cannot undo that themselves.
        const confirmed = await alert({
          title: texts.confirmDemote.title(messages.roles[next]),
          description: texts.confirmDemote.text,
          confirm: texts.confirmDemote.confirm,
          tone: "danger",
        });
        if (!confirmed) {
          return;
        }
      }
      role.mutate({ ...target(member), body: { role: next } });
    },
    setStatus: (member, next) => {
      if (!busy) {
        status.mutate({ ...target(member), body: { status: next } });
      }
    },
    remove: async (member) => {
      const confirmed = await alert({
        title: texts.confirmRemove.title(nameOf(member)),
        description: texts.confirmRemove.text,
        confirm: texts.confirmRemove.confirm,
        tone: "danger",
      });
      if (confirmed) {
        removal.mutate(target(member));
      }
    },
    leave: async (member) => {
      const confirmed = await alert({
        title: texts.confirmLeave.title(space.name),
        description: texts.confirmLeave.text,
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
