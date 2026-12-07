import { useMemo } from "react";
import { useDefaultLayout } from "react-resizable-panels";
import { useSignedInAccount } from "@/components/account/use-signed-in-account";
import { panelStorage } from "@/lib/storage";

type PanelLayout = Pick<ReturnType<typeof useDefaultLayout>, "defaultLayout" | "onLayoutChanged">;

// Die Breiten einer Gruppe von Spalten, am Gerät und je Account gemerkt. `panels` sind die Spalten, die gerade stehen: Jede Zusammenstellung merkt sich ihre eigenen Breiten.
export function usePanelLayout(id: string, panels: readonly string[]): PanelLayout {
  const account = useSignedInAccount();
  const storage = useMemo(() => panelStorage(account.id), [account.id]);
  const key = panels.join(",");
  const panelIds = useMemo(() => key.split(","), [key]);
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id,
    panelIds,
    storage,
    // Gemerkt wird, was die Person einstellt, nicht was ein schmaleres Fenster daraus macht.
    onlySaveAfterUserInteractions: true,
  });
  return { defaultLayout, onLayoutChanged };
}
