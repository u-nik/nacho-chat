// What the blocks of a GIF say about it, without decoding a picture.
export interface GifShape {
  // The canvas, on which every frame has its place.
  width: number;
  height: number;
  // At most as many as were asked for.
  frames: number;
}

const EXTENSION = 0x21;
const IMAGE_DESCRIPTOR = 0x2c;
const GRAPHIC_CONTROL = 0xf9;
// The canvas: signature, width, height, fields, background and proportions.
const SCREEN = 13;

// How many bytes the table of colours takes that the fields of a canvas or of a frame announce.
function colourBytes(fields: number): number {
  return (fields & 0x80) === 0 ? 0 : 3 << (1 + (fields & 0x07));
}

// Reads the canvas and counts the frames of a GIF, up to `most`; null if it is none. It steps from block to block as
// the server does (`gifFrames` in apps/server/internal/imaging): a frame counts from its descriptor on, whether or not
// its pixels are all there, and whatever is no block ends the count.
export function gifShape(data: Uint8Array, most: number): GifShape | null {
  const signature = String.fromCharCode(...data.subarray(0, 6));
  if (data.length < SCREEN || (signature !== "GIF87a" && signature !== "GIF89a")) {
    return null;
  }
  const byte = (at: number) => data[at] ?? 0;
  const shape = { width: byte(6) | (byte(7) << 8), height: byte(8) | (byte(9) << 8), frames: 0 };
  let at = SCREEN + colourBytes(byte(10));
  while (at + 1 < data.length && shape.frames < most) {
    if (byte(at) === IMAGE_DESCRIPTOR && at + 10 <= data.length) {
      shape.frames += 1;
      // Behind the descriptor and its colours comes the size of the codes, then the pixels.
      at += 10 + colourBytes(byte(at + 9)) + 1;
    } else if (byte(at) === EXTENSION) {
      // What stands before a frame has a length of its own; every other extension is a chain of blocks.
      at += 2;
      if (byte(at - 1) === GRAPHIC_CONTROL) {
        at += 6;
        continue;
      }
    } else {
      break;
    }
    // Blocks of up to 255 bytes each, up to the empty one that ends them.
    while (at < data.length && byte(at) !== 0) {
      at += 1 + byte(at);
    }
    at += 1;
  }
  return shape;
}
