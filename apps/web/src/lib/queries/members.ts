import { queryOptions } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import { nameQuery, withoutBots } from "@/lib/members";
import { builtInRole } from "@/lib/roles";
import { cursorQuery, cursorQueryOptions } from "./cursor";

// A selection list shows this many matches; whoever needs more keeps typing.
const MEMBER_SEARCH_SIZE = 8;
// A selection of people offers this many per page, the "Written by" filter this many.
const MEMBER_CHOICE_SIZE = 50;
const AUTHOR_CHOICE_SIZE = 20;

type MemberListQuery = NonNullable<paths["/api/v1/spaces/{spaceId}/members"]["get"]["parameters"]["query"]>;

// What the server narrows the list by: the name of a built-in role, or the ID of one of the Space (lib/roles.ts).
function roleFilter(role: string | undefined): Pick<MemberListQuery, "role" | "roleId"> | null {
  if (role === undefined) {
    return null;
  }
  const builtIn = builtInRole(role);
  return builtIn === null ? { roleId: role } : { role: builtIn };
}

export const memberQueries = {
  // The whole list in the largest pages: every page counts against the server's rate limit. With `role` only the
  // members with that role: one every Space has, such as the guests, or the ID of one of the Space. Never the bots: they
  // are listed in "Integrations".
  list: (spaceId: string, role?: string) => {
    const filter = roleFilter(role);
    return cursorQueryOptions(
      $api.queryOptions("get", "/api/v1/spaces/{spaceId}/members", {
        params: { path: { spaceId }, ...(filter === null ? {} : { query: filter }) },
      }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET("/api/v1/spaces/{spaceId}/members", {
          params: {
            path: { spaceId },
            query: { ...cursorQuery(cursor), limit: LIMITS.pageSizeMax, bots: false, ...filter },
          },
          signal,
        });
        return data === undefined ? data : withoutBots(data);
      },
    );
  },
  // Whom a selection offers: active members whose name contains `query`, with `outside` only those who do not belong to
  // this conversation, with `inside` only those who do. The search runs on the server, further pages on request.
  choices: (spaceId: string, text: string, { outside, inside }: { outside?: string; inside?: string } = {}) => {
    const query = nameQuery(text);
    const filter: MemberListQuery = {
      status: "active",
      limit: MEMBER_CHOICE_SIZE,
      ...(query === "" ? {} : { query }),
      ...(outside === undefined ? {} : { outside }),
      ...(inside === undefined ? {} : { inside }),
    };
    return cursorQueryOptions(
      $api.queryOptions("get", "/api/v1/spaces/{spaceId}/members", { params: { path: { spaceId }, query: filter } })
        .queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET("/api/v1/spaces/{spaceId}/members", {
          params: { path: { spaceId }, query: { ...filter, ...cursorQuery(cursor) } },
          signal,
        });
        return data;
      },
    );
  },
  // Whom the "Written by" filter offers: deactivated members too, because their messages remain.
  authors: (spaceId: string, text: string) => {
    const query = nameQuery(text);
    return queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/members", {
        params: { path: { spaceId }, query: { limit: AUTHOR_CHOICE_SIZE, ...(query === "" ? {} : { query }) } },
      }),
      staleTime: 30 * 1000,
    });
  },
  // A member, even a removed one: for a name that no loaded list knows.
  one: (spaceId: string, memberId: string) =>
    $api.queryOptions("get", "/api/v1/spaces/{spaceId}/members/{memberId}", {
      params: { path: { spaceId, memberId } },
    }),
  // The first members whose name contains `query`: for selection lists that do not page.
  search: (spaceId: string, text: string) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/members", {
        params: { path: { spaceId }, query: { query: nameQuery(text), limit: MEMBER_SEARCH_SIZE } },
      }),
      staleTime: 30 * 1000,
    }),
};

const MEMBERS_PATH = "/api/v1/spaces/{spaceId}/members" satisfies keyof paths;
const MEMBER_PATH = "/api/v1/spaces/{spaceId}/members/{memberId}" satisfies keyof paths;

export const memberKeys = {
  // The member lists of all Spaces: the name from the profile appears in each.
  lists: () => ["get", MEMBERS_PATH] as const,
  // Everything loaded from a Space's members: the list and every search in it.
  ofSpace: (spaceId: string) => ["get", MEMBERS_PATH, { params: { path: { spaceId } } }] as const,
  // Every member of a Space loaded on their own (`memberQueries.one`), by the path of that route.
  detailsOf: (spaceId: string) => ["get", MEMBER_PATH, { params: { path: { spaceId } } }] as const,
  // The selections that offer who does not belong to a conversation yet: they hold only until the next change of its
  // members.
  outside: (spaceId: string, conversationId: string) =>
    ["get", MEMBERS_PATH, { params: { path: { spaceId }, query: { outside: conversationId } } }] as const,
  // Those that offer who belongs to it; the same holds for them.
  inside: (spaceId: string, conversationId: string) =>
    ["get", MEMBERS_PATH, { params: { path: { spaceId }, query: { inside: conversationId } } }] as const,
};
