import type { Schema } from "./schema";

export type Permission = Schema<"Permission">;
export type BuiltInRole = Schema<"BuiltInRole">;
// A role the Space made for itself.
export type SpaceRole = Schema<"SpaceRole">;
export type SpaceRoleList = Schema<"SpaceRoleList">;
export type CustomRole = Schema<"CustomRole">;

// The draft of a role of the Space: name, description and every permission as a switch of its own, side by side.
export interface RoleDraft extends Record<Permission, boolean>, Record<string, unknown> {
  name: string;
  description: string;
}
