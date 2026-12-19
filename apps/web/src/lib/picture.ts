import { LIMITS } from "../constants/limits.ts";

// The centered square crop of an image (left, top, edge) and the edge length it is scaled to: at most the one the
// server keeps, and never more than the image provides.
export interface SquareCrop {
  left: number;
  top: number;
  edge: number;
  size: number;
}

// null: the image has no area.
export function squareCrop(width: number, height: number): SquareCrop | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    return null;
  }
  const edge = Math.floor(Math.min(width, height));
  return {
    left: Math.floor((width - edge) / 2),
    top: Math.floor((height - edge) / 2),
    edge,
    size: Math.min(edge, LIMITS.pictureSide),
  };
}

// Whether every pixel is opaque; pixels are the values of a canvas, four per pixel (red, green, blue, alpha).
export function isOpaque(pixels: ArrayLike<number>): boolean {
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] !== 255) {
      return false;
    }
  }
  return true;
}

// Why a chosen file does not become a picture: the browser cannot read it as an image.
export class PictureError extends Error {
  constructor() {
    super("The file cannot be read as an image");
    this.name = "PictureError";
  }
}

function encoded(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob === null ? reject(new PictureError()) : resolve(blob)), type, quality);
  });
}

// Turns a chosen file into the picture the server accepts: the centered square crop, scaled down, as JPEG or, with
// transparent areas, as PNG. Whatever the browser can read as an image it can convert this way; the server converts it
// once more itself afterwards.
export async function preparePicture(file: Blob): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new PictureError();
  }
  try {
    const crop = squareCrop(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (crop === null || context === null) {
      throw new PictureError();
    }
    canvas.width = crop.size;
    canvas.height = crop.size;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, crop.left, crop.top, crop.edge, crop.edge, 0, 0, crop.size, crop.size);
    const opaque = isOpaque(context.getImageData(0, 0, crop.size, crop.size).data);
    const picture = await (opaque ? encoded(canvas, "image/jpeg", 0.9) : encoded(canvas, "image/png"));
    if (picture.size > LIMITS.pictureBytes) {
      throw new PictureError();
    }
    return picture;
  } finally {
    bitmap.close();
  }
}

// The size of an image scaled down to fit into a square box with its proportions; one that fits keeps its size. null:
// the image has no area.
export function fitInBox(width: number, height: number, box: number): { width: number; height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    return null;
  }
  const scale = Math.min(1, box / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

// Turns a chosen file into the picture of an emoji of the Space (3.28): the whole image, scaled down to fit the box the
// server keeps, as a PNG. Of an animation the browser draws the first frame; the server converts it once more itself.
export async function prepareEmojiPicture(file: Blob): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new PictureError();
  }
  try {
    const size = fitInBox(bitmap.width, bitmap.height, LIMITS.customEmojiSide);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (size === null || context === null) {
      throw new PictureError();
    }
    canvas.width = size.width;
    canvas.height = size.height;
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    const picture = await encoded(canvas, "image/png");
    if (picture.size > LIMITS.customEmojiBytes) {
      throw new PictureError();
    }
    return picture;
  } finally {
    bitmap.close();
  }
}
