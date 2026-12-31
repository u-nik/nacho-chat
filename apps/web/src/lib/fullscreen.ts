// Safari on an iPhone shows only a video of its own in full screen, through this call.
interface PhoneVideo extends HTMLVideoElement {
  webkitEnterFullscreen: () => void;
  webkitDisplayingFullscreen: boolean;
}

export const showsFullscreen =
  document.fullscreenEnabled === true || "webkitEnterFullscreen" in HTMLVideoElement.prototype;

function isPhoneVideo(element: HTMLMediaElement): element is PhoneVideo {
  return "webkitEnterFullscreen" in element;
}

export function isInFullscreen(element: HTMLMediaElement): boolean {
  return document.fullscreenElement === element || (isPhoneVideo(element) && element.webkitDisplayingFullscreen);
}

export function enterFullscreen(element: HTMLMediaElement): void {
  if (document.fullscreenEnabled === true) {
    void element.requestFullscreen().catch(() => {});
  } else if (isPhoneVideo(element)) {
    element.webkitEnterFullscreen();
  }
}
