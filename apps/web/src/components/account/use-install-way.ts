import { useSyncExternalStore } from "react";
import { currentInstallWay, watchInstallWay } from "@/lib/browser-install";
import type { InstallWay } from "@/lib/install";

// How this browser puts the app on the device; it changes with the browser's offer and when the app is installed.
export function useInstallWay(): InstallWay {
  return useSyncExternalStore(watchInstallWay, currentInstallWay);
}
