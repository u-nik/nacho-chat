import type { components } from "./api/schema";

type Role = components["schemas"]["Role"];
type MemberStatus = components["schemas"]["MemberStatus"];

// Die Tabelle der Rechte aus der Spezifikation (3.3). Die Oberfläche zeigt danach an, durchgesetzt wird im Server.

export function canEditSpaceSettings(role: Role): boolean {
  return role === "owner" || role === "admin";
}

export function canDeleteSpace(role: Role): boolean {
  return role === "owner";
}

export function canInvite(role: Role, settings: { membersMayInvite: boolean }): boolean {
  return role === "owner" || role === "admin" || (role === "member" && settings.membersMayInvite);
}

// Rolle vergeben, deaktivieren, entfernen: Owner bei allen, Admins nie bei einem Owner.
export function canManageMember(actor: Role, target: Role): boolean {
  return actor === "owner" || (actor === "admin" && target !== "owner");
}

// Owner zu ernennen oder herabzustufen bleibt Ownern vorbehalten.
export function assignableRoles(actor: Role, target: Role): Role[] {
  if (actor === "owner") {
    return ["owner", "admin", "member"];
  }
  if (actor === "admin" && target !== "owner") {
    return ["admin", "member"];
  }
  return [];
}

const RANK: Record<Role, number> = { member: 0, admin: 1, owner: 2 };

// Wer die eigene Rolle herabstuft, kann sie sich nicht selbst zurückgeben; die Oberfläche fragt deshalb vorher nach.
export function isDemotion(from: Role, to: Role): boolean {
  return RANK[to] < RANK[from];
}

export interface MemberActor {
  memberId: string;
  role: Role;
}

export interface MemberTarget {
  id: string;
  role: Role;
  status: MemberStatus;
}

export interface MemberActions {
  // Leer: Die Rolle lässt sich nicht ändern.
  roles: Role[];
  setStatus: boolean;
  remove: boolean;
  // Nur am eigenen Eintrag: Anzeigename für diesen Space und Verlassen.
  rename: boolean;
  leave: boolean;
}

// Ob der letzte Owner betroffen ist, weiß nur der Server (`last_owner`): Die Liste kommt seitenweise.
export function memberActions(actor: MemberActor, target: MemberTarget): MemberActions {
  const self = actor.memberId === target.id;
  if (target.status === "removed") {
    return { roles: [], setStatus: false, remove: false, rename: false, leave: false };
  }
  const manages = canManageMember(actor.role, target.role);
  return {
    roles: assignableRoles(actor.role, target.role),
    setStatus: manages && !self,
    remove: manages && !self,
    rename: self,
    leave: self,
  };
}

export function hasMemberActions(actions: MemberActions): boolean {
  return actions.roles.length > 0 || actions.setStatus || actions.remove || actions.rename || actions.leave;
}

// Nachrichten (apps/server/internal/authz): bearbeiten nur, wer sie schrieb; löschen außerdem Owner und Admins. Das Mitglied gehört der Konversation an.
export interface MessageActor {
  memberId: string;
  role: Role;
}

export function canEditMessage(actor: MessageActor, authorId: string): boolean {
  return actor.memberId === authorId;
}

export function canDeleteMessage(actor: MessageActor, authorId: string): boolean {
  return actor.memberId === authorId || actor.role === "owner" || actor.role === "admin";
}
