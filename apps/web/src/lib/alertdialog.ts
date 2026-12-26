import { createStore } from "zustand/vanilla";

export interface AlertOptions {
  title: string;
  description: string;
  confirm: string;
  // Without it, the dialog labels the button "Cancel".
  cancel?: string;
  // `danger` for actions that cannot be undone.
  tone?: "default" | "danger";
  // Where focus goes on closing if the button that led here can disappear meanwhile (returnFocus).
  fallbackFocus?: (() => HTMLElement | null) | undefined;
}

// Something that can happen along with the confirmed action, as a checkbox below the text.
export interface AlertChoice {
  label: string;
  checked: boolean;
}

export interface AlertRequest extends AlertOptions {
  id: number;
  choice?: AlertChoice;
  resolve: (confirmed: boolean, checked: boolean) => void;
}

interface AlertState {
  // The frontmost confirmation prompt is visible; others wait behind it.
  requests: AlertRequest[];
}

export const alertStore = createStore<AlertState>(() => ({ requests: [] }));

let nextId = 1;

function ask(request: Omit<AlertRequest, "id">): void {
  const id = nextId;
  nextId += 1;
  alertStore.setState((state) => ({ requests: [...state.requests, { ...request, id }] }));
}

// Replacement for window.confirm: shows a confirmation prompt and returns whether it was confirmed. AlertDialogHost
// draws the dialog.
export function alert(options: AlertOptions): Promise<boolean> {
  return new Promise((resolve) => ask({ ...options, resolve }));
}

// Like `alert`, with a checkbox: returns whether it was checked on confirming, and null if the prompt was cancelled.
export function alertWithChoice(options: AlertOptions, choice: AlertChoice): Promise<boolean | null> {
  return new Promise((resolve) =>
    ask({ ...options, choice, resolve: (confirmed, checked) => resolve(confirmed ? checked : null) }),
  );
}

export function checkAlertChoice(id: number, checked: boolean): void {
  alertStore.setState((state) => ({
    requests: state.requests.map((entry) =>
      entry.id === id && entry.choice !== undefined ? { ...entry, choice: { ...entry.choice, checked } } : entry,
    ),
  }));
}

export function settleAlert(id: number, confirmed: boolean): void {
  const request = alertStore.getState().requests.find((entry) => entry.id === id);
  if (request === undefined) {
    return;
  }
  alertStore.setState((state) => ({ requests: state.requests.filter((entry) => entry.id !== id) }));
  request.resolve(confirmed, request.choice?.checked === true);
}

// Answers all open confirmation prompts with "Cancel": if the dialog cannot be drawn, no caller waits forever.
export function cancelAlerts(): void {
  const { requests } = alertStore.getState();
  alertStore.setState({ requests: [] });
  for (const request of requests) {
    request.resolve(false, false);
  }
}
