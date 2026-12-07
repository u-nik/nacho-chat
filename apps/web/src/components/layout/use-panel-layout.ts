import { useMemo } from "react";
import { useDefaultLayout } from "react-resizable-panels";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { panelStorage } from "@/lib/storage";

type PanelLayout = Pick<ReturnType<typeof useDefaultLayout>, "defaultLayout" | "onLayoutChanged">;

// The widths of a group of columns, remembered on the device and per account. `panels` are the columns currently shown:
// every combination remembers its own widths.
export function usePanelLayout(id: string, panels: readonly string[]): PanelLayout {
  const account = useSignedInAccount();
  const storage = useMemo(() => panelStorage(account.id), [account.id]);
  const key = panels.join(",");
  const panelIds = useMemo(() => key.split(","), [key]);
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id,
    panelIds,
    storage,
    // What the person sets is remembered, not what a narrower window makes of it.
    onlySaveAfterUserInteractions: true,
  });
  return { defaultLayout, onLayoutChanged };
}
