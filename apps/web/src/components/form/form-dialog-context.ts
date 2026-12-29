import { createContext, useCallback, useContext, useEffect, useId } from "react";

export interface FormDialogGuard {
  // Unsaved input: closing asks first.
  dirty: boolean;
  // Saving is in progress: closing waits.
  busy: boolean;
}

interface FormDialogControls {
  close: () => void;
  // Asks about unsaved input, as closing does. false: the person stays, or something is being saved.
  mayLeave: () => Promise<boolean>;
  // What a content reports under a name of its own; null takes it back.
  report: (source: string, guard: FormDialogGuard | null) => void;
  // Whether a content other than this one has unsaved input or is saving.
  isHeldBeside: (source: string) => boolean;
  // Any content has unsaved input.
  unsaved: boolean;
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

// For what leads away from the dialog other than by closing it: asks first if there is unsaved input.
export function useMayLeaveFormDialog(): () => Promise<boolean> {
  return useControls().mayLeave;
}

// Whether anything in the dialog is not saved yet, also on a tab that is not shown.
export function useFormDialogUnsaved(): boolean {
  return useControls().unsaved;
}

// Tells the surrounding FormDialog whether input is pending or saving is in progress, for as long as the content is
// there. Contents side by side, such as the tabs of a channel, each report for themselves; the returned function says
// whether another one holds the dialog open.
export function useFormDialogGuard({ dirty, busy }: FormDialogGuard): () => boolean {
  const { report, isHeldBeside } = useControls();
  const source = useId();
  useEffect(() => {
    report(source, { dirty, busy });
  }, [report, source, dirty, busy]);
  useEffect(() => () => report(source, null), [report, source]);
  return useCallback(() => isHeldBeside(source), [isHeldBeside, source]);
}
