import { LIMITS } from "../constants/limits.ts";

// Der mittige quadratische Ausschnitt eines Bildes (left, top, edge) und die Kantenlänge, auf die er kommt: höchstens die, die der Server behält, und nie mehr als das Bild hergibt.
export interface SquareCrop {
  left: number;
  top: number;
  edge: number;
  size: number;
}

// null: Das Bild hat keine Fläche.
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

// Ob jedes Pixel deckt; pixels sind die Werte eines Canvas, vier je Pixel (Rot, Grün, Blau, Deckkraft).
export function isOpaque(pixels: ArrayLike<number>): boolean {
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] !== 255) {
      return false;
    }
  }
  return true;
}

// Warum aus einer gewählten Datei kein Bild wird: Der Browser kann sie nicht als Bild lesen.
export class PictureError extends Error {
  constructor() {
    super("Die Datei lässt sich nicht als Bild lesen");
    this.name = "PictureError";
  }
}

function encoded(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob === null ? reject(new PictureError()) : resolve(blob)), type, quality);
  });
}

// Macht aus einer gewählten Datei das Bild, das der Server annimmt: den mittigen quadratischen Ausschnitt, verkleinert, als JPEG oder, mit durchsichtigen Stellen, als PNG. Was der Browser als Bild lesen kann, kann er so umrechnen; der Server rechnet danach noch einmal selbst.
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
