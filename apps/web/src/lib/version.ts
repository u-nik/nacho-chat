// Höchstens ein Reload in dieser Zeit: Im Rollout antworten alte und neue Pods abwechselnd, die Seite lüde sonst im Kreis.
export const RELOAD_COOLDOWN_MS = 30 * 60 * 1000;

export interface ReloadCheck {
  clientBuild: string;
  serverBuild: string;
  lastReloadAt: number | null;
  now: number;
  // Die Person tippt, eine Mutation läuft oder ein Dialog ist offen.
  busy: boolean;
}

// Kennung unter `task web`: Vite tauscht Module selbst aus, der Server im Cluster hat immer einen anderen Build.
export const DEV_BUILD = "dev";

export function shouldReload(check: ReloadCheck): boolean {
  if (check.clientBuild === DEV_BUILD || check.serverBuild === check.clientBuild || check.busy) {
    return false;
  }
  return check.lastReloadAt === null || check.now - check.lastReloadAt >= RELOAD_COOLDOWN_MS;
}

// Der erste gemeldete Build, der vom Client abweicht: Im Rollout melden WebSocket und API verschiedene.
export function differingBuild(clientBuild: string, reported: readonly (string | null | undefined)[]): string | null {
  return reported.find((build) => build != null && build !== "" && build !== clientBuild) ?? null;
}
