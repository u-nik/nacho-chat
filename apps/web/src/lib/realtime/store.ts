import { create } from "zustand";

export type ConnectionStatus = "connecting" | "open" | "closed";

interface RealtimeState {
  status: ConnectionStatus;
  // Der Build, den realtime beim letzten Verbindungsaufbau gemeldet hat.
  serverBuild: string | null;
  setStatus: (status: ConnectionStatus) => void;
  setServerBuild: (build: string) => void;
}

// Flüchtiger Zustand der WebSocket-Verbindung; Serverdaten stehen im Query-Cache.
export const useRealtimeStore = create<RealtimeState>((set) => ({
  status: "connecting",
  serverBuild: null,
  setStatus: (status) => set({ status }),
  setServerBuild: (serverBuild) => set({ serverBuild }),
}));
