import { type RefObject, type SyntheticEvent, useEffect, useRef, useState } from "react";
import { nextRate, shownDuration } from "@/lib/media";
import { claimPlayback, releasePlayback, usePlaybackStore } from "@/lib/playback";

// Safari on an iPhone shows only a video of its own in full screen, through this call.
interface PhoneVideo extends HTMLVideoElement {
  webkitEnterFullscreen: () => void;
  webkitDisplayingFullscreen: boolean;
}

// How long a new address lasts at least.
const RENEW_MS = 60_000;

const showsFullscreen = document.fullscreenEnabled === true || "webkitEnterFullscreen" in HTMLVideoElement.prototype;

function isPhoneVideo(element: HTMLMediaElement): element is PhoneVideo {
  return "webkitEnterFullscreen" in element;
}

function isInFullscreen(element: HTMLMediaElement): boolean {
  return document.fullscreenElement === element || (isPhoneVideo(element) && element.webkitDisplayingFullscreen);
}

interface MediaPlayer {
  elementRef: RefObject<(HTMLAudioElement & HTMLVideoElement) | null>;
  // What the audio or video element gets.
  elementProps: {
    src: string;
    preload: "none" | "metadata" | "auto";
    controls: boolean;
    onPlay: () => void;
    onPause: () => void;
    onEnded: () => void;
    onTimeUpdate: () => void;
    onLoadedMetadata: () => void;
    onDurationChange: () => void;
    onPlaying: () => void;
    onWaiting: () => void;
    onVolumeChange: () => void;
    onRateChange: () => void;
    onError: (event: SyntheticEvent) => void;
  };
  playing: boolean;
  // Playing, but the sound has not arrived yet.
  waiting: boolean;
  // The file does not play here; playing tries again.
  failed: boolean;
  // In seconds.
  position: number;
  duration: number;
  rate: number;
  volume: number;
  muted: boolean;
  toggle: () => void;
  seek: (position: number) => void;
  changeRate: () => void;
  changeVolume: (volume: number) => void;
  toggleMuted: () => void;
  // Null where the browser shows nothing in full screen.
  fullscreen: (() => void) | null;
}

// Plays a file in place. Before the first click, a file of a message loads nothing, unless nobody has said how long it
// plays (`durationMs`): then its start, where that is written. `scanned`: one that nothing has scanned loads not even
// that, only whoever clicks opens it.
export function useMediaPlayer(
  src: string,
  durationMs: number | null,
  fileId: string | null,
  scanned: boolean,
): MediaPlayer {
  const elementRef = useRef<(HTMLAudioElement & HTMLVideoElement) | null>(null);
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [position, setPosition] = useState(0);
  const [read, setRead] = useState(0);
  const [inFullscreen, setInFullscreen] = useState(false);
  const { rate, volume, muted } = usePlaybackStore();
  // When the file was last asked for again (performance.now()).
  const renewedAt = useRef(Number.NEGATIVE_INFINITY);

  useEffect(() => {
    const element = elementRef.current;
    if (element !== null) {
      // Loading a file sets the speed back to the default.
      element.defaultPlaybackRate = rate;
      element.playbackRate = rate;
      element.volume = volume;
      element.muted = muted;
    }
  }, [rate, volume, muted]);

  useEffect(() => {
    const element = elementRef.current;
    const onFullscreen = () => setInFullscreen(element !== null && document.fullscreenElement === element);
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreen);
      if (element !== null) {
        element.pause();
        releasePlayback(element);
      }
    };
  }, []);

  // Asks for the file once more and stays where it was.
  const reload = (element: HTMLMediaElement) => {
    // Not `position`, which still shows the end when a clip that has ended begins again.
    const { currentTime } = element;
    element.load();
    element.currentTime = currentTime;
  };

  const play = (element: HTMLMediaElement) => {
    setFailed(false);
    // A refusal arrives as an error of the element, or it is the pause that came in between.
    element.play().catch(() => {});
  };

  const seek = (to: number) => {
    const element = elementRef.current;
    if (element !== null) {
      element.currentTime = to;
      setPosition(to);
    }
  };

  // In full screen the person sets volume and speed on the browser's own controls. Only there: elsewhere the event
  // follows what the players chose, and may come after the next choice.
  const takeSettings = () => {
    const element = elementRef.current;
    if (element !== null && isInFullscreen(element)) {
      usePlaybackStore.setState({ rate: element.playbackRate, volume: element.volume, muted: element.muted });
    }
  };

  const stopped = () => {
    const element = elementRef.current;
    if (element !== null) {
      releasePlayback(element);
    }
    setPlaying(false);
    setWaiting(false);
  };

  return {
    elementRef,
    elementProps: {
      src,
      // A clip on the composer is in the tab already: its first picture shows at once.
      preload: fileId === null ? "auto" : durationMs === null && scanned ? "metadata" : "none",
      // In full screen the browser's own controls take over: the player's stay behind on the page.
      controls: inFullscreen,
      onPlay: () => {
        const element = elementRef.current;
        if (element !== null) {
          claimPlayback(element, fileId);
        }
        setPlaying(true);
      },
      onPause: stopped,
      onEnded: stopped,
      onTimeUpdate: () => setPosition(elementRef.current?.currentTime ?? 0),
      onLoadedMetadata: () => setRead(elementRef.current?.duration ?? 0),
      onDurationChange: () => setRead(elementRef.current?.duration ?? 0),
      onPlaying: () => setWaiting(false),
      onWaiting: () => setWaiting(true),
      onVolumeChange: takeSettings,
      onRateChange: takeSettings,
      onError: () => {
        const element = elementRef.current;
        if (element === null) {
          return;
        }
        // The signed address of a file is valid for half an hour at most (5.10): whoever goes on after a longer pause gets
        // a new one. An error that comes back at once has another reason.
        if (read > 0 && performance.now() - renewedAt.current > RENEW_MS) {
          renewedAt.current = performance.now();
          reload(element);
          if (playing) {
            play(element);
          }
          return;
        }
        // An error alone leaves the element playing: the next click would only pause it.
        element.pause();
        stopped();
        setFailed(true);
      },
    },
    playing,
    waiting,
    failed,
    position,
    duration: shownDuration(read, durationMs),
    rate,
    volume,
    muted,
    toggle: () => {
      const element = elementRef.current;
      if (element === null) {
        return;
      }
      if (!element.paused) {
        element.pause();
        return;
      }
      if (failed) {
        reload(element);
      }
      play(element);
    },
    seek,
    changeRate: () => usePlaybackStore.setState({ rate: nextRate(rate) }),
    changeVolume: (next) => usePlaybackStore.setState({ volume: next, muted: next === 0 }),
    toggleMuted: () => usePlaybackStore.setState({ muted: !muted, ...(volume === 0 && { volume: 1 }) }),
    fullscreen: showsFullscreen
      ? () => {
          const element = elementRef.current;
          if (element === null) {
            return;
          }
          if (document.fullscreenEnabled === true) {
            void element.requestFullscreen().catch(() => {});
          } else if (isPhoneVideo(element)) {
            element.webkitEnterFullscreen();
          }
        }
      : null,
  };
}
