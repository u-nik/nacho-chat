import { queryOptions } from "@tanstack/react-query";
import { LIMITS } from "@/constants/limits";
import { $api, api } from "@/lib/api/client";
import type { paths } from "@/lib/api/schema";
import { nameQuery } from "@/lib/members";
import { cursorQuery, cursorQueryOptions } from "./cursor";

// So viele Treffer zeigt eine Auswahlliste; wer mehr braucht, tippt weiter.
const MEMBER_SEARCH_SIZE = 8;
// So viele bietet eine Auswahl von Personen je Seite an, so viele der Filter „Geschrieben von“.
const MEMBER_CHOICE_SIZE = 50;
const AUTHOR_CHOICE_SIZE = 20;

type MemberListQuery = NonNullable<paths["/api/v1/spaces/{spaceId}/members"]["get"]["parameters"]["query"]>;

export const memberQueries = {
  // Die ganze Liste in den größten Seiten: Jede Seite zählt bei der Bremse des Servers.
  list: (spaceId: string) =>
    cursorQueryOptions(
      $api.queryOptions("get", "/api/v1/spaces/{spaceId}/members", { params: { path: { spaceId } } }).queryKey,
      async (cursor, signal) => {
        const { data } = await api.GET("/api/v1/spaces/{spaceId}/members", {
          params: { path: { spaceId }, query: { ...cursorQuery(cursor), limit: LIMITS.pageSizeMax } },
          signal,
        });
        return data;
      },
    ),
  // Wen eine Auswahl anbietet: aktive Mitglieder, deren Name `query` enthält, mit `outside` nur die, die dieser Konversation nicht angehören. Gesucht wird auf dem Server, weitere Seiten auf Wunsch.
  choices: (spaceId: string, text: string, outside?: string) => {
    const query = nameQuery(text);
    const filter: MemberListQuery = {
      status: "active",
      limit: MEMBER_CHOICE_SIZE,
      ...(query === "" ? {} : { query }),
      ...(outside === undefined ? {} : { outside }),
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
  // Wen der Filter „Geschrieben von“ anbietet: auch Deaktivierte, denn ihre Nachrichten bleiben.
  authors: (spaceId: string, text: string) => {
    const query = nameQuery(text);
    return queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/members", {
        params: { path: { spaceId }, query: { limit: AUTHOR_CHOICE_SIZE, ...(query === "" ? {} : { query }) } },
      }),
      staleTime: 30 * 1000,
    });
  },
  // Ein Mitglied, auch ein entferntes: für einen Namen, den keine geladene Liste kennt.
  one: (spaceId: string, memberId: string) =>
    $api.queryOptions("get", "/api/v1/spaces/{spaceId}/members/{memberId}", {
      params: { path: { spaceId, memberId } },
    }),
  // Die ersten Mitglieder, deren Name `query` enthält: für Auswahllisten, die nicht blättern.
  search: (spaceId: string, text: string) =>
    queryOptions({
      ...$api.queryOptions("get", "/api/v1/spaces/{spaceId}/members", {
        params: { path: { spaceId }, query: { query: nameQuery(text), limit: MEMBER_SEARCH_SIZE } },
      }),
      staleTime: 30 * 1000,
    }),
};

const MEMBERS_PATH = "/api/v1/spaces/{spaceId}/members" satisfies keyof paths;

export const memberKeys = {
  // Die Mitgliederlisten aller Spaces: Der Name aus dem Profil erscheint in jeder.
  lists: () => ["get", MEMBERS_PATH] as const,
  // Alles, was aus den Mitgliedern eines Space geladen ist: die Liste und jede Suche darin.
  ofSpace: (spaceId: string) => ["get", MEMBERS_PATH, { params: { path: { spaceId } } }] as const,
  // Die Auswahlen, die anbieten, wer einer Konversation noch nicht angehört: Sie gelten nur bis zur nächsten Änderung ihrer Mitglieder.
  outside: (spaceId: string, conversationId: string) =>
    ["get", MEMBERS_PATH, { params: { path: { spaceId }, query: { outside: conversationId } } }] as const,
};
