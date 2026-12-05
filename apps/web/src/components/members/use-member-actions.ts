import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { memberLabel } from "@/lib/members";
import { memberQueries } from "@/lib/queries/members";
import { spaceQueries } from "@/lib/queries/spaces";
import { useMessages } from "@/messages";
import type { Member, Role, Space } from "@/types";

export interface MemberActionHandlers {
  changeRole: (member: Member, role: Role) => void;
  setStatus: (member: Member, status: "active" | "deactivated") => void;
  remove: (member: Member) => void;
  leave: (member: Member) => void;
  // Solange eine Aktion läuft und die Liste neu lädt, sind alle Zeilen gesperrt.
  busy: boolean;
}

const MEMBER_PATH = "/api/v1/spaces/{spaceId}/members/{memberId}";

// Die Aktionen an den Zeilen der Mitgliederliste. Was erlaubt ist, entscheidet der Server; Fehler erscheinen als Toast.
export function useMemberActions(space: Space): MemberActionHandlers {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const texts = messages.members;
  const target = (member: Member) => ({ params: { path: { spaceId: space.id, memberId: member.id } } });
  const nameOf = (member: Member) => memberLabel(member, texts.deletedAccount);

  // Eine Änderung am eigenen Eintrag ändert auch die Rolle in der Liste der Spaces und damit, was die Oberfläche anbietet.
  const reload = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: memberQueries.list(space.id).queryKey }),
      queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey }),
    ]);

  const role = $api.useMutation("patch", MEMBER_PATH, {
    meta: { errorToast: texts.roleFailed },
    onSuccess: async (member) => {
      await reload();
      toast.success(texts.roleChanged(nameOf(member), messages.roles[member.role]), { testId: "toast-role-changed" });
    },
  });

  const status = $api.useMutation("patch", MEMBER_PATH, {
    meta: { errorToast: texts.statusFailed },
    onSuccess: async (member) => {
      await reload();
      const text = member.status === "active" ? texts.activated : texts.deactivated;
      toast.success(text(nameOf(member)), { testId: "toast-status-changed" });
    },
  });

  const removal = $api.useMutation("delete", MEMBER_PATH, {
    meta: { errorToast: texts.removeFailed },
    onSuccess: async () => {
      await reload();
      toast.success(texts.removed, { testId: "toast-member-removed" });
    },
  });

  const departure = $api.useMutation("delete", MEMBER_PATH, {
    meta: { errorToast: texts.leaveFailed },
    onSuccess: async () => {
      const listKey = spaceQueries.list().queryKey;
      // Erst aus der Liste, dann zur Startseite: Sie entscheidet anhand der Liste, wohin es geht.
      queryClient.setQueryData(listKey, (list) =>
        list === undefined ? list : { ...list, items: list.items.filter((entry) => entry.id !== space.id) },
      );
      await navigate({ to: "/" });
      toast.success(texts.left(space.name), { testId: "toast-space-left" });
      await queryClient.invalidateQueries({ queryKey: listKey });
    },
  });

  const busy = role.isPending || status.isPending || removal.isPending || departure.isPending || departure.isSuccess;

  return {
    changeRole: (member, next) => {
      if (!busy && next !== member.role) {
        role.mutate({ ...target(member), body: { role: next } });
      }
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
