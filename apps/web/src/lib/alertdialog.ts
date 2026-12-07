import { createStore } from "zustand/vanilla";

export interface AlertOptions {
  title: string;
  description: string;
  confirm: string;
  // Without it, the dialog labels the button "Cancel".
  cancel?: string;
  // `danger` for actions that cannot be undone.
  tone?: "default" | "danger";
}

export interface AlertRequest extends AlertOptions {
  id: number;
  resolve: (confirmed: boolean) => void;
}

interface AlertState {
  // The frontmost confirmation prompt is visible; others wait behind it.
  requests: AlertRequest[];
}

export const alertStore = createStore<AlertState>(() => ({ requests: [] }));

let nextId = 1;

// Replacement for window.confirm: shows a confirmation prompt and returns whether it was confirmed. AlertDialogHost
// draws the dialog.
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

// Answers all open confirmation prompts with "Cancel": if the dialog cannot be drawn, no caller waits forever.
export function cancelAlerts(): void {
  const { requests } = alertStore.getState();
  alertStore.setState({ requests: [] });
  for (const request of requests) {
    request.resolve(false);
  }
}
