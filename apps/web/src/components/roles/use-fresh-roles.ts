import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { reportMutationError } from "@/lib/queries/client";
import { fetchRoles } from "@/lib/queries/roles";
import type { SpaceRoleList } from "@/types";

// Reads the roles anew before a confirmation, which says how many people it affects. Once at a time: another click
// meanwhile does nothing. undefined: nothing is asked and nothing happens, because the page shows something else by the
// time the answer comes, or because the roles could not be read; the error appears under the title of the action.
export function useFreshRoles(spaceId: string): (failed: string) => Promise<SpaceRoleList | undefined> {
  const queryClient = useQueryClient();
  const reading = useRef(false);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return async (failed) => {
    if (reading.current) {
      return undefined;
    }
    reading.current = true;
    try {
      const roles = await fetchRoles(queryClient, spaceId);
      return shown.current ? roles : undefined;
    } catch (error) {
      if (shown.current) {
        reportMutationError(failed, error);
      }
      return undefined;
    } finally {
      reading.current = false;
    }
  };
}
