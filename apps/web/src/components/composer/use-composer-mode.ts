import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { COMPOSER_SETTING, type ComposerMode, composerModeOf } from "@/lib/composer";
import { adoptResponse, cacheStamp } from "@/lib/queries/changes";
import { clientSettingQueries } from "@/lib/queries/client-settings";
import { useMessages } from "@/messages";

const SETTING_PATH = "/api/v1/account/client-settings/{key}";

export interface ComposerModeSetting {
  // null while the account has not answered: the text field shows until then.
  mode: ComposerMode | null;
  // Whether the switch can change it now: the account's choice and its version are known, and no change is on its way
  // (from any composer or edit field).
  changeable: boolean;
  // The account's choice could not be read: rich text applies, and the switch waits for the next attempt.
  unknown: boolean;
  // false: nothing changes (the same field, or the switch cannot change it now).
  change: (mode: ComposerMode) => boolean;
}

// Which field the person writes in, the same on all of their devices (client setting `composer`, specification 3.7):
// rich text unless they chose the text field with Markdown. If the account cannot be asked, rich text applies. A change
// shows at once; if it fails, what the account keeps comes back.
export function useComposerMode(): ComposerModeSetting {
  const texts = useMessages().composer.format;
  const queryClient = useQueryClient();
  const query = clientSettingQueries.one(COMPOSER_SETTING);
  const setting = useQuery(query);
  const stampBefore = useRef("");
  const save = $api.useMutation("put", SETTING_PATH, {
    meta: { errorToast: texts.modeFailed },
    onSuccess: (saved) => adoptResponse(queryClient, query.queryKey, saved, stampBefore.current),
    onError: async (error) => {
      // As with the colour scheme: the choice may have been saved elsewhere; the next attempt waits for its version.
      const reloaded = queryClient.invalidateQueries({ queryKey: query.queryKey });
      if (hasErrorCode(error, "precondition_failed")) {
        await reloaded;
      }
    },
  });
  // A change from the switch of another composer or edit field, which each have their own.
  const elsewhere = useIsMutating({
    predicate: (mutation) => {
      const variables = mutation.state.variables as { params?: { path?: { key?: string } } } | undefined;
      return variables?.params?.path?.key === COMPOSER_SETTING;
    },
  });
  const stored = setting.data === undefined ? (setting.isError ? "rich" : null) : composerModeOf(setting.data.value);
  const mode = save.isPending ? composerModeOf(save.variables.body.value) : stored;
  // Without the version the account would refuse the change.
  const changeable = setting.data !== undefined && !setting.isFetching && elsewhere === 0;
  return {
    mode,
    changeable,
    unknown: setting.data === undefined && setting.isError,
    change: (next) => {
      if (!changeable || setting.data === undefined || next === mode) {
        return false;
      }
      const { etag } = setting.data;
      stampBefore.current = cacheStamp(queryClient, query.queryKey);
      save.mutate({
        params: { path: { key: COMPOSER_SETTING }, header: etag === undefined ? {} : { "If-Match": etag } },
        body: { value: next },
      });
      return true;
    },
  };
}
