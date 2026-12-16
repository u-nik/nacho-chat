import { type CustomHotkeys, detectPlatform } from "@tanstack/react-hotkeys";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { alert } from "@/lib/alertdialog";
import { $api, api } from "@/lib/api/client";
import {
  accountHotkeys,
  hotkeysSettingKey,
  readCustomHotkeys,
  readHotkeySync,
  sameHotkeys,
  sanitizeHotkeys,
  syncStart,
  writeCustomHotkeys,
  writeHotkeySync,
} from "@/lib/hotkeys";
import { accountQueries } from "@/lib/queries/account";
import { adoptResponse, cacheStamp } from "@/lib/queries/changes";
import { clientSettingQueries } from "@/lib/queries/client-settings";
import { accountStorageKey } from "@/lib/storage";
import { useMessages } from "@/messages";
import type { HotkeySync } from "./hotkey-sync";

const SETTING_PATH = "/api/v1/account/client-settings/{key}";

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

  // The switch applies to the device: another tab of the browser that turns it on or off, or changes the device's
  // bindings, is followed here, so that a tab no longer writes to the account once syncing is off.
  useEffect(() => {
    const syncKey = accountStorageKey(account.id, "hotkeys-sync");
    const hotkeysKey = accountStorageKey(account.id, "hotkeys");
    const follow = (event: StorageEvent) => {
      if (event.key === syncKey || event.key === null) {
        setOn(readHotkeySync(account.id));
      }
      if (event.key === hotkeysKey || event.key === null) {
        const stored = readCustomHotkeys(account.id);
        setLocal((current) => (sameHotkeys(current, stored) ? current : stored));
      }
    };
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, [account.id]);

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

  // Signing out, here or in another tab, empties the cache: what was started for the account no longer applies then.
  const signedIn = () => queryClient.getQueryData(accountQueries.current().queryKey)?.id === account.id;

  // The account's bindings win; if the device has bindings of its own, they go only once the person has confirmed it.
  // If the account keeps none yet, it gets the device's. What the device keeps is read now: another tab may have
  // changed it since this one started.
  const turnOn = async () => {
    setStarting(true);
    try {
      const current = await queryClient.fetchQuery({ ...query, staleTime: 0 });
      if (!signedIn()) {
        return;
      }
      const device = readCustomHotkeys(account.id);
      const start = syncStart(device, accountHotkeys(current));
      if (start.kind === "confirm") {
        const confirmed = await alert({
          title: texts.sync.confirmTitle,
          description: texts.sync.confirmText,
          confirm: texts.sync.confirm,
        });
        if (!confirmed || !signedIn()) {
          return;
        }
      }
      if (start.kind === "upload") {
        const stamp = cacheStamp(queryClient, query.queryKey);
        const { data } = await api.PUT(SETTING_PATH, { params: { path: { key } }, body: { value: device } });
        if (!signedIn()) {
          return;
        }
        adoptResponse(queryClient, query.queryKey, data, stamp);
      }
      writeHotkeySync(account.id, true);
      setOn(true);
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
  const waiting = on && setting.data === undefined;
  const sync: HotkeySync = {
    on,
    pending,
    waiting,
    loadError: waiting ? setting.error : null,
    reload: () => void setting.refetch(),
    turn: async (next) => {
      if (pending || next === on) {
        return;
      }
      if (next) {
        await turnOn();
      } else {
        turnOff();
      }
    },
  };
  return { custom, change, sync };
}
