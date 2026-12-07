import { useState } from "react";
import { type AlertOptions, alert } from "@/lib/alertdialog";
import { preparePicture } from "@/lib/picture";

// Warum aus der gewählten Datei kein Bild wurde, bevor der Server sie sah.
export type PictureProblem = "unreadable";

export interface PictureControl {
  choose: (file: File) => void;
  // Fragt nach und entfernt dann; true, wenn die Person es bestätigt hat.
  remove: () => Promise<boolean>;
  // Das Bild wird umgerechnet, gespeichert oder entfernt; bis dahin startet nichts Neues.
  busy: boolean;
  problem: PictureProblem | null;
  // Der Fehler der letzten Anfrage, sonst null.
  error: unknown;
}

// Was ein Bild (Avatar, Icon eines Space) beim Server ändert: die beiden Anfragen und ihr Zustand.
interface PictureRequests {
  send: (picture: Blob) => void;
  remove: () => void;
  // Die Rückfrage vor dem Entfernen: Es gilt sofort, beim Icon eines Space für alle.
  removal: Pick<AlertOptions, "title" | "description" | "confirm">;
  pending: boolean;
  error: unknown;
  reset: () => void;
}

// Wählen und Entfernen eines Bildes: Die Datei wird im Browser zum Quadrat, das der Server annimmt, und erst dann geschickt.
export function usePictureControl(requests: PictureRequests): PictureControl {
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<PictureProblem | null>(null);
  const busy = preparing || requests.pending;

  // Wer neu wählt oder entfernt, hat die Meldung zum letzten Versuch gesehen.
  const start = () => {
    requests.reset();
    setProblem(null);
  };

  return {
    choose: (file) => {
      if (busy) {
        return;
      }
      start();
      setPreparing(true);
      preparePicture(file)
        .then((picture) => requests.send(picture))
        .catch(() => setProblem("unreadable"))
        .finally(() => setPreparing(false));
    },
    remove: async () => {
      if (busy) {
        return false;
      }
      const confirmed = await alert({ ...requests.removal, tone: "danger" });
      if (confirmed) {
        start();
        requests.remove();
      }
      return confirmed;
    },
    busy,
    problem,
    error: requests.error,
  };
}
