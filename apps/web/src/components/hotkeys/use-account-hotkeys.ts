import { type CustomHotkeys, detectPlatform } from "@tanstack/react-hotkeys";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { alert } from "@/lib/alertdialog";
import { $api, api } from "@/lib/api/client";
import {
  hotkeysSettingKey,
  readCustomHotkeys,
  readHotkeySync,
  sanitizeHotkeys,
  syncStart,
  writeCustomHotkeys,
  writeHotkeySync,
} from "@/lib/hotkeys";
import { adoptResponse, cacheStamp } from "@/lib/queries/changes";
import { clientSettingQueries } from "@/lib/queries/client-settings";
import { useMessages } from "@/messages";
import type { ClientSetting } from "@/types";
import type { HotkeySync } from "./hotkey-sync";

const SETTING_PATH = "/api/v1/account/client-settings/{key}";

// The account keeps bindings only once a value came back with a version; null: it keeps none yet.
function accountHotkeys(setting: ClientSetting | undefined): CustomHotkeys | null {
  return setting?.etag === undefined ? null : sanitizeHotkeys(setting.value);
}

interface AccountHotkeys {
  custom: CustomHotkeys;
  change: (next: CustomHotkeys) => void;
  sync: HotkeySync;
}

// The signed-in person's own bindings: on the device, or, once "Use my shortcuts on all my devices" is on, with the
// account, which keeps them separately for macOS and the other systems. The device keeps a copy of the account's: they
// apply at the next start until the account has answered, and they stay when syncing is turned off again.
export function useAccountHotkeys(): AccountHotkeys {
  const texts = useMessages().hotkeys;
  const queryClient = useQueryClient();
  const account = useSignedInAccount();
  const key = hotkeysSettingKey(detectPlatform());
  const query = clientSettingQueries.one(key);
  const [on, setOn] = useState(() => readHotkeySync(account.id));
  const [local, setLocal] = useState(() => readCustomHotkeys(account.id));
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<unknown>(null);
  const setting = useQuery({ ...query, enabled: on });
  // What the cache held when the change went out: the response does not replace what arrived after it unseen.
  const stampBefore = useRef("");
  const save = $api.useMutation("put", SETTING_PATH, {
    meta: { errorToast: texts.sync.failed },
    onSuccess: (saved) => adoptResponse(queryClient, query.queryKey, saved, stampBefore.current),
    // The change may have been saved although its response got lost, or another device saved others in the meantime:
    // what the account keeps now applies.
    onError: () => queryClient.invalidateQueries({ queryKey: query.queryKey }),
  });
  const remote = useMemo(() => (on ? accountHotkeys(setting.data) : null), [on, setting.data]);
  // A change shows as made until the account has answered; if it fails, what the account keeps comes back.
  const saving = save.isPending ? save.variables : undefined;
  const custom = useMemo(
    () => (saving === undefined ? (remote ?? local) : sanitizeHotkeys(saving.body.value)),
    [saving, remote, local],
  );

  useEffect(() => {
    if (remote !== null) {
      writeCustomHotkeys(account.id, remote);
    }
  }, [account.id, remote]);

  const change = (next: CustomHotkeys) => {
    if (!on) {
      setLocal(next);
      writeCustomHotkeys(account.id, next);
      return;
    }
    // Locked in the dialog meanwhile: without the version the account would reject the change.
    if (setting.data === undefined || save.isPending) {
      return;
    }
    const { etag } = setting.data;
    stampBefore.current = cacheStamp(queryClient, query.queryKey);
    save.mutate({
      params: { path: { key }, header: etag === undefined ? {} : { "If-Match": etag } },
      body: { value: next },
    });
  };

  // The account's bindings win; if the device has bindings of its own, they go only once the person has confirmed it.
  // If the account keeps none yet, it gets the device's.
  const turnOn = async () => {
    setStarting(true);
    setStartError(null);
    try {
      const current = await queryClient.fetchQuery({ ...query, staleTime: 0 });
      const start = syncStart(local, accountHotkeys(current));
      if (start.kind === "confirm") {
        const confirmed = await alert({
          title: texts.sync.confirmTitle,
          description: texts.sync.confirmText,
          confirm: texts.sync.confirm,
        });
        if (!confirmed) {
          return;
        }
      }
      if (start.kind === "upload") {
        const stamp = cacheStamp(queryClient, query.queryKey);
        const { data } = await api.PUT(SETTING_PATH, { params: { path: { key } }, body: { value: local } });
        adoptResponse(queryClient, query.queryKey, data, stamp);
      }
      writeHotkeySync(account.id, true);
      setOn(true);
    } catch (error) {
      setStartError(error);
    } finally {
      setStarting(false);
    }
  };

  const turnOff = () => {
    setLocal(custom);
    writeCustomHotkeys(account.id, custom);
    writeHotkeySync(account.id, false);
    setOn(false);
  };

  const pending = starting || save.isPending;
  const sync: HotkeySync = {
    on,
    pending,
    waiting: on && setting.data === undefined,
    error: startError ?? (on && setting.data === undefined ? setting.error : null),
    retry: () => {
      if (startError === null) {
        void setting.refetch();
      } else {
        void turnOn();
      }
    },
    turn: (next) => {
      if (pending || next === on) {
        return;
      }
      if (next) {
        void turnOn();
      } else {
        turnOff();
      }
    },
  };
  return { custom, change, sync };
}
