import { createStore } from "zustand/vanilla";

export interface AlertOptions {
  title: string;
  description: string;
  confirm: string;
  // Fehlt die Angabe, beschriftet der Dialog die Schaltfläche mit „Abbrechen“.
  cancel?: string;
  // `danger` für Aktionen, die sich nicht zurücknehmen lassen.
  tone?: "default" | "danger";
}

export interface AlertRequest extends AlertOptions {
  id: number;
  resolve: (confirmed: boolean) => void;
}

interface AlertState {
  // Die vorderste Rückfrage ist sichtbar, weitere warten dahinter.
  requests: AlertRequest[];
}

export const alertStore = createStore<AlertState>(() => ({ requests: [] }));

let nextId = 1;

// Ersatz für window.confirm: zeigt eine Rückfrage und liefert, ob sie bestätigt wurde. Den Dialog zeichnet AlertDialogHost.
export function alert(options: AlertOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const request: AlertRequest = { ...options, id: nextId, resolve };
    nextId += 1;
    alertStore.setState((state) => ({ requests: [...state.requests, request] }));
  });
}

export function settleAlert(id: number, confirmed: boolean): void {
  const request = alertStore.getState().requests.find((entry) => entry.id === id);
  if (request === undefined) {
    return;
  }
  alertStore.setState((state) => ({ requests: state.requests.filter((entry) => entry.id !== id) }));
  request.resolve(confirmed);
}

// Beantwortet alle offenen Rückfragen mit „Abbrechen“: Kann der Dialog nicht gezeichnet werden, wartet kein Aufrufer für immer.
export function cancelAlerts(): void {
  const { requests } = alertStore.getState();
  alertStore.setState({ requests: [] });
  for (const request of requests) {
    request.resolve(false);
  }
}
