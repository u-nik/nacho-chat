import { createContext, useContext, useEffect } from "react";

export interface FormDialogGuard {
  // Ungespeicherte Eingaben: Schließen fragt nach.
  dirty: boolean;
  // Es wird gespeichert: Schließen wartet.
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
    throw new Error("Der Inhalt eines FormDialog braucht einen FormDialog als Vorfahren");
  }
  return controls;
}

// Schließt den umgebenden FormDialog ohne Rückfrage, etwa nach dem Speichern.
export function useCloseFormDialog(): () => void {
  return useControls().close;
}

// Meldet dem umgebenden FormDialog, ob Eingaben offen sind oder gerade gespeichert wird.
export function useFormDialogGuard({ dirty, busy }: FormDialogGuard): void {
  const { report } = useControls();
  useEffect(() => {
    report({ dirty, busy });
  }, [report, dirty, busy]);
}
