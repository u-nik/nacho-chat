import { createContext, useContext, useEffect } from "react";

export interface FormDialogGuard {
  // Unsaved input: closing asks first.
  dirty: boolean;
  // Saving is in progress: closing waits.
  busy: boolean;
}

interface FormDialogControls {
  close: () => void;
  report: (guard: FormDialogGuard) => void;
}

export const FormDialogContext = createContext<FormDialogControls | null>(null);

function useControls(): FormDialogControls {
  const controls = useContext(FormDialogContext);
  if (controls === null) {
    throw new Error("The content of a FormDialog needs a FormDialog as an ancestor");
  }
  return controls;
}

// Closes the surrounding FormDialog without a confirmation prompt, for example after saving.
export function useCloseFormDialog(): () => void {
  return useControls().close;
}

// Tells the surrounding FormDialog whether input is pending or saving is in progress.
export function useFormDialogGuard({ dirty, busy }: FormDialogGuard): void {
  const { report } = useControls();
  useEffect(() => {
    report({ dirty, busy });
  }, [report, dirty, busy]);
}
