import { create } from "zustand";

export type ConnectionStatus = "connecting" | "open" | "closed";

interface RealtimeState {
  status: ConnectionStatus;
  // The build realtime reported on the last connection setup.
  serverBuild: string | null;
  setStatus: (status: ConnectionStatus) => void;
  setServerBuild: (build: string) => void;
}

// Ephemeral state of the WebSocket connection; server data is in the query cache.
export const useRealtimeStore = create<RealtimeState>((set) => ({
  status: "connecting",
  serverBuild: null,
  setStatus: (status) => set({ status }),
  setServerBuild: (serverBuild) => set({ serverBuild }),
}));
