import { fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { roleDescriptionProblem, roleNameProblem } from "@/lib/roles";
import { trimSpace } from "@/lib/text";
import type { RoleDraft } from "@/types";
import type { RoleFieldErrors } from "./role-fields";

interface RoleErrors {
  // The input itself is not ready to be sent.
  local: boolean;
  errors: RoleFieldErrors;
  // An error that is not attached to any of the fields; otherwise null.
  error: unknown;
}

// What is wrong with name and description: what the browser can tell itself, then what the server said about the last
// attempt. `checked`: whether there was one; before it, the fields say nothing.
export function roleErrors(
  draft: Pick<RoleDraft, "name" | "description">,
  failure: unknown,
  checked: boolean,
): RoleErrors {
  const local = {
    name: roleNameProblem(trimSpace(draft.name)),
    description: roleDescriptionProblem(draft.description),
  };
  const server = {
    name: hasErrorCode(failure, "role_name_taken") ? ("taken" as const) : fieldErrorCode(failure, "name"),
    description: fieldErrorCode(failure, "description"),
  };
  const atField = server.name !== null || server.description !== null;
  const fieldOnly = atField && !hasOtherFieldErrors(failure, ["name", "description"]);
  return {
    local: local.name !== null || local.description !== null,
    errors: {
      name: checked ? (local.name ?? server.name) : null,
      description: checked ? (local.description ?? server.description) : null,
    },
    error: fieldOnly ? null : (failure ?? null),
  };
}
