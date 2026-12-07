import { useState } from "react";
import { type AlertOptions, alert } from "@/lib/alertdialog";
import { preparePicture } from "@/lib/picture";

// Why the chosen file did not become a picture before the server saw it.
export type PictureProblem = "unreadable";

export interface PictureControl {
  choose: (file: File) => void;
  // Asks first and then removes; true if the person confirmed it.
  remove: () => Promise<boolean>;
  // The picture is being converted, saved or removed; until then nothing new starts.
  busy: boolean;
  problem: PictureProblem | null;
  // The error of the last request, otherwise null.
  error: unknown;
}

// What a picture (avatar, a Space's icon) changes at the server: the two requests and their state.
interface PictureRequests {
  send: (picture: Blob) => void;
  remove: () => void;
  // The confirmation prompt before removing: it takes effect immediately, for a Space's icon for everyone.
  removal: Pick<AlertOptions, "title" | "description" | "confirm">;
  pending: boolean;
  error: unknown;
  reset: () => void;
}

// Choosing and removing a picture: in the browser the file becomes the square that the server accepts, and only then is
// it sent.
export function usePictureControl(requests: PictureRequests): PictureControl {
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<PictureProblem | null>(null);
  const busy = preparing || requests.pending;

  // Whoever chooses again or removes has seen the message about the last attempt.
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
