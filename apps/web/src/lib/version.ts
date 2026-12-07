// At most one reload in this time: during a rollout, old and new pods answer in turn, and the page would otherwise
// reload in a loop.
export const RELOAD_COOLDOWN_MS = 30 * 60 * 1000;

export interface ReloadCheck {
  clientBuild: string;
  serverBuild: string;
  lastReloadAt: number | null;
  now: number;
  // The person is typing, a mutation is running or a dialog is open.
  busy: boolean;
}

// Identifier under `task web`: Vite replaces modules itself, and the server in the cluster always has a different
// build.
export const DEV_BUILD = "dev";

export function shouldReload(check: ReloadCheck): boolean {
  if (check.clientBuild === DEV_BUILD || check.serverBuild === check.clientBuild || check.busy) {
    return false;
  }
  return check.lastReloadAt === null || check.now - check.lastReloadAt >= RELOAD_COOLDOWN_MS;
}

// The first reported build that differs from the client's: during a rollout, the WebSocket and the API report different
// ones.
export function differingBuild(clientBuild: string, reported: readonly (string | null | undefined)[]): string | null {
  return reported.find((build) => build != null && build !== "" && build !== clientBuild) ?? null;
}
