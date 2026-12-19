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
  // The device's bindings, kept equal to its copy: what this tab or another one stores there, or the account's.
  const [local, setLocal] = useState(() => readCustomHotkeys(account.id));
  // The same for what is awaited: turning on decides with what the device keeps by then.
  const latestLocal = useRef(local);
  const [starting, setStarting] = useState(false);
  const setting = useQuery({ ...query, enabled: on });
  // Signing out, here or in another tab, empties the cache: what was started for the account no longer applies then.
  const signedIn = () => queryClient.getQueryData(accountQueries.current().queryKey)?.id === account.id;
  // What the cache held when the change went out: the response does not replace what arrived after it unseen.
  const stampBefore = useRef("");
  const save = $api.useMutation("put", SETTING_PATH, {
    meta: { errorToast: texts.sync.failed },
    onSuccess: (saved) => {
      if (signedIn()) {
        adoptResponse(queryClient, query.queryKey, saved, stampBefore.current);
      }
    },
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
    latestLocal.current = local;
  }, [local]);

  useEffect(() => {
    if (remote !== null) {
      writeCustomHotkeys(account.id, remote);
      setLocal((current) => (sameHotkeys(current, remote) ? current : remote));
    }
  }, [account.id, remote]);

  // The switch belongs to the device, as does the copy: a tab follows another tab of the browser that turns it on or off
  // or changes the bindings. Once it is off, the tab no longer writes to the account. While it is on, the tab loads what
  // the account keeps anew, since the other tab may have changed it; turned on, it forgets what it loaded before. A tab
  // that is turning on itself leaves the switch to that (turnOn).
  useEffect(() => {
    const syncKey = accountStorageKey(account.id, "hotkeys-sync");
    const hotkeysKey = accountStorageKey(account.id, "hotkeys");
    const { queryKey } = clientSettingQueries.one(key);
    const follow = (event: StorageEvent) => {
      if (event.key !== null && event.key !== syncKey && event.key !== hotkeysKey) {
        return;
      }
      const stored = readCustomHotkeys(account.id);
      setLocal((current) => (sameHotkeys(current, stored) ? current : stored));
      if (starting) {
        return;
      }
      const syncing = readHotkeySync(account.id);
      if (syncing && on) {
        void queryClient.invalidateQueries({ queryKey, exact: true });
      } else if (syncing) {
        void queryClient.resetQueries({ queryKey, exact: true });
      }
      setOn(syncing);
    };
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, [account.id, key, on, starting, queryClient]);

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
  // If the account keeps none yet, it gets the device's, as they are once the account has answered. If another tab has
  // turned it on meanwhile, that applies.
  const turnOn = async () => {
    setStarting(true);
    try {
      const current = await queryClient.fetchQuery({ ...query, staleTime: 0 });
      if (!signedIn() || readHotkeySync(account.id)) {
        return;
      }
      const device = latestLocal.current;
      const start = syncStart(device, accountHotkeys(current));
      if (start.kind === "confirm") {
        const confirmed = await alert({
          title: texts.sync.confirmTitle,
          description: texts.sync.confirmText,
          confirm: texts.sync.confirm,
        });
        if (!confirmed || !signedIn() || readHotkeySync(account.id)) {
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
      if (readHotkeySync(account.id)) {
        setOn(true);
      }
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
