import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo } from "react";
import { appliedTheme, applyTheme, decodeThemeCache, encodeThemeCache } from "@/lib/appearance";
import { accountQueries } from "@/lib/queries/account";
import { spaceQueries } from "@/lib/queries/spaces";
import { spaceBySlug } from "@/lib/spaces";
import { accountStorageKey, writeAccountValue } from "@/lib/storage";
import { formatShareCode, parseShareCode } from "@/lib/theme";
import type { Account } from "@/types";

// The colors of the page (docs/specification.md 3.16): in a Space with colors of one's own, those; otherwise the
// account's scheme. The Spaces from the startup call carry their membership, so switching Spaces switches the colors
// without a request; the device keeps them for the next start (index.html).
export function useAppearance(account: Account): void {
  const queryClient = useQueryClient();
  const slug = useParams({ strict: false, select: (params) => params.slug });
  // Not useActiveSpace: a failed list of Spaces must not take the whole shell down with it.
  const spaces = useQuery(spaceQueries.list()).data?.items;
  const space = slug === undefined || spaces === undefined ? null : spaceBySlug(spaces, slug);
  const colors = space?.membership.colors;
  const scheme = account.colorScheme ?? "system";
  // The colors as text: a list that loads again brings new objects with the same colors, which derive the same.
  const code = colors == null ? null : formatShareCode(colors);
  const applied = useMemo(() => appliedTheme(scheme, code === null ? null : parseShareCode(code)), [scheme, code]);

  // Before the browser paints: switching Spaces shows no frame in the colors of the one before.
  useLayoutEffect(() => {
    applyTheme(document, applied);
    writeAccountValue(account.id, "theme", encodeThemeCache({ colorScheme: scheme, applied }));
  }, [account.id, scheme, applied]);

  // Whoever leaves the signed-in pages (signed out, account deleted) sees Nacho's own colors there.
  useLayoutEffect(() => () => applyTheme(document, appliedTheme(undefined, null)), []);

  // Another tab of the browser saved another scheme: this one loads the profile again and follows. Colors of one's own
  // reach every tab through the connection (memberships.changed).
  useEffect(() => {
    const key = accountStorageKey(account.id, "theme");
    const follow = (event: StorageEvent) => {
      if (event.key !== key) {
        return;
      }
      const stored = decodeThemeCache(event.newValue);
      if (stored !== null && stored.colorScheme !== scheme) {
        void queryClient.invalidateQueries({ queryKey: accountQueries.current().queryKey, exact: true });
      }
    };
    window.addEventListener("storage", follow);
    return () => window.removeEventListener("storage", follow);
  }, [account.id, scheme, queryClient]);
}
