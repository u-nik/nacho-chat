// What the browser's choice of a screen takes beyond the types of the DOM library.
interface ScreenOptions extends DisplayMediaStreamOptions {
  audio: boolean | (MediaTrackConstraints & { restrictOwnAudio?: boolean });
  systemAudio?: "include" | "exclude";
}

// At most 1080p, as livekit-client asks for itself: encoding a larger picture costs the sender too much.
const SCREEN_SIZE = { width: 1920, height: 1080 };
const SCREEN_FRAME_RATE = 30;

// Safari, but no other browser that names it: only Safari says "Version".
const SAFARI = /\bVersion\/(\d+)[\d.]* (?:Mobile\/\S+ )?Safari\//;
// The desktop app on macOS: Safari's engine, whose web view says neither "Version" nor "Safari". The app offers the
// screen only with an engine later than that of Safari 17 (apps/desktop/src-tauri/src/media.rs).
const APPLE_WEB_VIEW = /\bAppleWebKit\/[\d.]+ \(KHTML, like Gecko\)$/;

// What the page asks the browser for when the person shares their screen.
//
// The sound of the whole system contains the call itself, and two people who share it would send each other's voices
// back. So the browser leaves out the page's own sound (restrictOwnAudio), and where it cannot, it offers no sound of
// the system, only that of a tab.
export function screenOptions(supported: MediaTrackSupportedConstraints, userAgent: string): ScreenOptions {
  const leavesOutOwn = "restrictOwnAudio" in supported && supported.restrictOwnAudio === true;
  const safari = SAFARI.exec(userAgent)?.[1];
  const apple = safari !== undefined || APPLE_WEB_VIEW.test(userAgent);
  return {
    // Safari 17 cannot be told a size, a bug of its own; livekit-client leaves it out there as well.
    video:
      safari === "17"
        ? true
        : {
            width: apple ? { max: SCREEN_SIZE.width } : { ideal: SCREEN_SIZE.width },
            height: apple ? { max: SCREEN_SIZE.height } : { ideal: SCREEN_SIZE.height },
            frameRate: SCREEN_FRAME_RATE,
          },
    audio: leavesOutOwn ? { restrictOwnAudio: true } : true,
    ...(!leavesOutOwn && { systemAudio: "exclude" }),
  };
}

// The page has asked again while the browser still had the person choose.
class ChoiceWithdrawn extends Error {}

// Counts how often the page has asked for a screen.
let asked = 0;

// Opens the browser's choice of screen, window or tab. Only straight from a click: Safari and Firefox refuse it after
// anything that takes time.
export async function captureScreen(): Promise<MediaStream> {
  const { mediaDevices, userAgent } = navigator;
  asked += 1;
  const mine = asked;
  try {
    return await mediaDevices.getDisplayMedia(screenOptions(mediaDevices.getSupportedConstraints(), userAgent));
  } catch (error) {
    // WebKit has one choice open at a time and ends the one before with an `AbortError`.
    throw mine === asked ? error : new ChoiceWithdrawn();
  }
}

export function stopCapture(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

export function isOff(stream: MediaStream): boolean {
  return stream.getVideoTracks().every((track) => track.readyState === "ended");
}

// Sends the picture and the sound of a screen, and waits for both, even if one of them fails. Throws what went wrong,
// unless the person stopped the screen in the browser's own bar meanwhile. The browser reports an end only then, not
// where a script stops the track, as livekit-client may when it gives up on one. The sound goes off with the picture.
export async function sendCapture(
  stream: MediaStream,
  send: (track: MediaStreamTrack) => Promise<unknown>,
): Promise<void> {
  if (isOff(stream)) {
    stopCapture(stream);
    return;
  }
  let stopped = false;
  for (const picture of stream.getVideoTracks()) {
    picture.addEventListener(
      "ended",
      () => {
        stopped = true;
      },
      { once: true },
    );
  }
  const sent = await Promise.allSettled(stream.getTracks().map(send));
  if (stopped) {
    stopCapture(stream);
    return;
  }
  const failed = sent.find((result) => result.status === "rejected");
  if (failed !== undefined) {
    throw failed.reason;
  }
}

// Whoever cancels the browser's choice of screen, or asks for another one meanwhile, has changed their mind: that is no
// problem.
export function choseNoScreen(error: unknown): boolean {
  return error instanceof ChoiceWithdrawn || (error instanceof Error && error.name === "NotAllowedError");
}
