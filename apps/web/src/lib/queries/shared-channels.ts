import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";

const INVITATIONS_PATH = "/api/v1/spaces/{spaceId}/channel-invitations" satisfies keyof paths;
const SHARED_PATH = "/api/v1/spaces/{spaceId}/shared-channels" satisfies keyof paths;

// Channels shared between two Spaces (docs/specification.md 3.27), for owners and admins. A Space shares few channels:
// neither list pages.
export const sharedChannelQueries = {
  // The channels this Space shares with another one, by name.
  list: (spaceId: string) => queryOptions($api.queryOptions("get", SHARED_PATH, { params: { path: { spaceId } } })),
  // The open invitations of other Spaces into the Space's channels; with `conversationId` the one of that channel.
  invitations: (spaceId: string, conversationId?: string) =>
    queryOptions(
      $api.queryOptions("get", INVITATIONS_PATH, {
        params: { path: { spaceId }, ...(conversationId === undefined ? {} : { query: { conversationId } }) },
      }),
    ),
  // Where an invitation link leads, for any signed-in account.
  preview: (token: string) =>
    queryOptions($api.queryOptions("get", "/api/v1/channel-invitations/{token}", { params: { path: { token } } })),
};

export const sharedChannelKeys = {
  // The open invitations of a Space: all of them and those of each channel.
  invitationsOf: (spaceId: string) => ["get", INVITATIONS_PATH, { params: { path: { spaceId } } }] as const,
  listOf: (spaceId: string) => ["get", SHARED_PATH, { params: { path: { spaceId } } }] as const,
};
