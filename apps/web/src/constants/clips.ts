// The longest a clip gets: the recording then stops by itself (specification 3.7).
export const CLIP_MAX_MS = 5 * 60 * 1000;

// Together, sound and picture of the longest clip stay well below what a file may weigh (LIMITS.fileSize): 80 of the 100
// MiB. A browser takes the numbers as a wish, so the recording also ends at CLIP_MAX_BYTES.
export const CLIP_AUDIO_BITS_PER_SECOND = 128_000;
export const CLIP_VIDEO_BITS_PER_SECOND = 2_000_000;
export const CLIP_MAX_BYTES = 95 * 1024 * 1024;

// The picture is at most this large (720p).
export const CLIP_VIDEO_WIDTH = 1280;
export const CLIP_VIDEO_HEIGHT = 720;
export const CLIP_VIDEO_FRAMES_PER_SECOND = 30;

// How often the browser hands over what it has recorded; at most this much is over CLIP_MAX_BYTES at the end.
export const CLIP_SLICE_MS = 1000;
// How often a whole picture comes in between the changes: a jump lands on one of them.
export const CLIP_KEYFRAME_MS = 2000;

// With this much time left, a screen reader hears it.
export const CLIP_WARNINGS_MS = [60_000, 10_000] as const;

// The speeds of the player, in the order its button goes through them.
export const PLAYBACK_RATES: readonly number[] = [1, 1.5, 2];

// The arrow keys move the player by this much, in a short clip by less.
export const SEEK_STEP_S = 5;
export const SEEK_STEP_SHORT_S = 1;
export const SEEK_SHORT_BELOW_S = 30;

// Longest wait for a browser to read duration and size of a file that is attached.
export const MEDIA_HINT_TIMEOUT_MS = 3000;
