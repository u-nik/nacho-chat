import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import { fieldErrorCode } from "@/lib/api/errors";
import type { paths } from "@/lib/api/schema";
import { type ChannelGroupChange, expectedList, sectionCollapsed, withCreatedGroup } from "@/lib/channel-groups";
import { channelGroupKeys, channelGroupQueries } from "@/lib/queries/channel-groups";
import { reportMutationError } from "@/lib/queries/client";
import { useMessages } from "@/messages";
import type { ChannelGroup, ChannelGroupList, SidebarSectionName, Space } from "@/types";

const LIST_PATH = "/api/v1/spaces/{spaceId}/members/{memberId}/channel-groups" satisfies keyof paths;
const GROUP_PATH = "/api/v1/spaces/{spaceId}/members/{memberId}/channel-groups/{channelGroupId}" satisfies keyof paths;
const CHANNEL_PATH =
  "/api/v1/spaces/{spaceId}/members/{memberId}/channel-groups/{channelGroupId}/channels/{conversationId}" satisfies keyof paths;
const SECTION_PATH = "/api/v1/spaces/{spaceId}/members/{memberId}/sidebar-sections/{section}" satisfies keyof paths;

// Whether the server took a name; if not, its error, which the form shows at the field where it belongs there.
export type SaveResult = { saved: true } | { saved: false; error: unknown };

export interface ChannelGroups {
  // null while the groups load, when they could not be loaded, and where the server does not know them yet (a pod of
  // the previous release, specification section 9): the sidebar then shows every conversation in its section.
  groups: readonly ChannelGroup[] | null;
  // The first try of the first load is running: the sidebar waits with the conversations, so that they do not jump into
  // their groups. Once it has failed, they show without groups while it tries again.
  loading: boolean;
  // Loading failed, other than at an older server: the sidebar says so and offers to try again.
  failed: boolean;
  // Which of "Channels" and "Direct messages" are collapsed; null where they cannot be collapsed: while the groups
  // load, when they could not be loaded, and where the server does not know the sections yet (a pod of the previous
  // release leaves them out of the list). Then both stay open.
  sections: Record<SidebarSectionName, boolean> | null;
  retry: () => void;
  create: (name: string, conversationId?: string) => Promise<SaveResult>;
  rename: (group: ChannelGroup, name: string) => Promise<SaveResult>;
  toggle: (group: ChannelGroup) => void;
  move: (group: ChannelGroup, position: number) => void;
  remove: (group: ChannelGroup) => void;
  place: (conversationId: string, groupId: string, position?: number) => void;
  release: (conversationId: string, groupId: string) => void;
  toggleSection: (section: SidebarSectionName) => void;
}

// The person's channel groups in the Space, whether their sections are collapsed, and what changes both (specification
// 3.24). Every change shows at once and goes back if the server refuses it; the event about it brings the other tabs
// along.
export function useChannelGroups(space: Space): ChannelGroups {
  const messages = useMessages();
  const texts = messages.sidebar.groups;
  const queryClient = useQueryClient();
  const spaceId = space.id;
  const memberId = space.membership.memberId;
  const list = useQuery(channelGroupQueries.list(spaceId, memberId));
  const key = channelGroupKeys.list(spaceId);
  const mutationKey = [...key, "change"];
  const path = { spaceId, memberId };
  // Trying again after a failure starts the list afresh (pending): the sidebar stays as it was meanwhile, with the
  // notice, so that focus goes from its button to the groups once they are there.
  const retrying = list.isPending && list.errorUpdateCount > 0;

  const { mutateAsync } = useMutation({
    mutationKey,
    mutationFn: async (change: ChannelGroupChange): Promise<ChannelGroup | null> => {
      switch (change.kind) {
        case "create": {
          const { kind: _kind, ...body } = change;
          const { data } = await api.POST(LIST_PATH, { params: { path }, body });
          return data ?? null;
        }
        case "update": {
          const { groupId, kind: _kind, ...body } = change;
          await api.PATCH(GROUP_PATH, { params: { path: { ...path, channelGroupId: groupId } }, body });
          return null;
        }
        case "delete":
          await api.DELETE(GROUP_PATH, { params: { path: { ...path, channelGroupId: change.groupId } } });
          return null;
        case "place":
          await api.PUT(CHANNEL_PATH, {
            params: { path: { ...path, channelGroupId: change.groupId, conversationId: change.conversationId } },
            body: change.position === undefined ? {} : { position: change.position },
          });
          return null;
        case "release":
          await api.DELETE(CHANNEL_PATH, {
            params: { path: { ...path, channelGroupId: change.groupId, conversationId: change.conversationId } },
          });
          return null;
        case "section":
          await api.PUT(SECTION_PATH, {
            params: { path: { ...path, section: change.section } },
            body: { collapsed: change.collapsed },
          });
          return null;
      }
    },
    onMutate: async (change) => {
      await queryClient.cancelQueries({ queryKey: key, exact: true });
      const before = queryClient.getQueryData<ChannelGroupList | null>(key);
      if (before !== undefined && before !== null) {
        queryClient.setQueryData<ChannelGroupList>(key, expectedList(before, change));
      }
      return { before };
    },
    onSuccess: (created) => {
      // The new group shows with the answer, not only once the list has loaded again.
      if (created !== null) {
        queryClient.setQueryData<ChannelGroupList | null>(key, (current) =>
          current === undefined || current === null
            ? current
            : { ...current, items: withCreatedGroup(current.items, created) },
        );
      }
    },
    onError: (error, change, context) => {
      if (context?.before !== undefined) {
        queryClient.setQueryData(key, context.before);
      }
      // A name the server refuses shows at the field of the form (ChannelGroupForm); everything else as a notice.
      const atName = "name" in change && change.name !== undefined && fieldErrorCode(error, "name") !== null;
      if (!atName) {
        reportMutationError(change.kind === "section" ? messages.sidebar.sectionFailed : texts.failed, error);
      }
    },
    onSettled: () => {
      // The last of several quick changes loads what the server holds; the earlier ones would only flicker.
      if (queryClient.isMutating({ mutationKey }) <= 1) {
        void queryClient.invalidateQueries({ queryKey: key, exact: true });
      }
    },
  });
  const run = async (change: ChannelGroupChange): Promise<SaveResult> => {
    try {
      await mutateAsync(change);
      return { saved: true };
    } catch (error) {
      // The list is back as it was; the notice or the form says why.
      return { saved: false, error };
    }
  };

  const data = list.data ?? null;
  return {
    groups: data?.items ?? null,
    loading: list.isPending && list.failureCount === 0 && !retrying,
    failed: list.isError || retrying,
    sections:
      data?.sections === undefined
        ? null
        : {
            channels: sectionCollapsed(data.sections, "channels"),
            directs: sectionCollapsed(data.sections, "directs"),
          },
    retry: () => void list.refetch(),
    create: (name, conversationId) =>
      run({ kind: "create", name, ...(conversationId === undefined ? {} : { conversationId }) }),
    rename: (group, name) => run({ kind: "update", groupId: group.id, name }),
    toggle: (group) => void run({ kind: "update", groupId: group.id, collapsed: !group.collapsed }),
    move: (group, position) => void run({ kind: "update", groupId: group.id, position }),
    remove: (group) => void run({ kind: "delete", groupId: group.id }),
    place: (conversationId, groupId, position) =>
      void run({ kind: "place", conversationId, groupId, ...(position === undefined ? {} : { position }) }),
    release: (conversationId, groupId) => void run({ kind: "release", conversationId, groupId }),
    toggleSection: (section) =>
      void run({ kind: "section", section, collapsed: !sectionCollapsed(data?.sections, section) }),
  };
}
