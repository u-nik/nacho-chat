import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { adoptResponse, cacheStamp } from "@/lib/queries/changes";
import { clientSettingQueries } from "@/lib/queries/client-settings";
import type { ClientSettingKey } from "@/types";

const SETTING_PATH = "/api/v1/account/client-settings/{key}";

export interface ClientSettingChoice {
  // `loading` until the account has answered; `unknown`: it could not be asked.
  state: "loading" | "unknown" | "known";
  // What the account keeps under the key, and at once what a change from here writes; whoever reads it is lenient.
  value: unknown;
  // Whether it can be changed now: its value and version are known, and no change is on its way, from anywhere.
  changeable: boolean;
  // false: nothing changes, because it cannot be changed now.
  change: (value: unknown) => boolean;
}

// One setting of the client that follows the person to all of their devices (specification 3.16). A change shows at
// once; if it fails, what the account keeps comes back, with `failed` as a toast.
export function useClientSetting(key: ClientSettingKey, failed: string): ClientSettingChoice {
  const queryClient = useQueryClient();
  const query = clientSettingQueries.one(key);
  const setting = useQuery(query);
  const stampBefore = useRef("");
  const save = $api.useMutation("put", SETTING_PATH, {
    meta: { errorToast: failed },
    onSuccess: (saved) => adoptResponse(queryClient, query.queryKey, saved, stampBefore.current),
    onError: async (error) => {
      // As with the colour scheme: the choice may have been saved elsewhere; the next attempt waits for its version.
      const reloaded = queryClient.invalidateQueries({ queryKey: query.queryKey });
      if (hasErrorCode(error, "precondition_failed")) {
        await reloaded;
      }
    },
  });
  // A change of the same setting from another place that shows it, which has its own.
  const elsewhere = useIsMutating({
    predicate: (mutation) => {
      const variables = mutation.state.variables as { params?: { path?: { key?: string } } } | undefined;
      return variables?.params?.path?.key === key;
    },
  });
  // Without the version the account would refuse the change.
  const changeable = setting.data !== undefined && !setting.isFetching && elsewhere === 0;
  return {
    state: setting.data !== undefined ? "known" : setting.isError ? "unknown" : "loading",
    value: save.isPending ? save.variables.body.value : setting.data?.value,
    changeable,
    change: (value) => {
      if (!changeable || setting.data === undefined) {
        return false;
      }
      const { etag } = setting.data;
      stampBefore.current = cacheStamp(queryClient, query.queryKey);
      save.mutate({
        params: { path: { key }, header: etag === undefined ? {} : { "If-Match": etag } },
        body: { value },
      });
      return true;
    },
  };
}
