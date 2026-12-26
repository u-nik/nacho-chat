import { MEDIA_HINT_TIMEOUT_MS } from "@/constants/clips";
import { type MediaHint, mediaHint } from "@/lib/media";

// How long a file on this device plays and how large its picture is, as this browser reads it; null for a file that is
// neither audio nor video, and for one the browser cannot read in time. The page loads nothing for it: the file is here.
export function readMediaHint(content: Blob): Promise<MediaHint | null> {
  if (!/^(audio|video)\//.test(content.type)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const address = URL.createObjectURL(content);
    const element = document.createElement("video");
    const finish = (hint: MediaHint | null) => {
      window.clearTimeout(timer);
      element.onloadedmetadata = null;
      element.onerror = null;
      element.removeAttribute("src");
      element.load();
      URL.revokeObjectURL(address);
      resolve(hint);
    };
    const timer = window.setTimeout(() => finish(null), MEDIA_HINT_TIMEOUT_MS);
    element.onloadedmetadata = () => finish(mediaHint(element.duration, element.videoWidth, element.videoHeight));
    element.onerror = () => finish(null);
    element.preload = "metadata";
    element.muted = true;
    element.src = address;
  });
}
