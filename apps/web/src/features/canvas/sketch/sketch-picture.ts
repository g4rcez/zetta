/** The longest side of a picture put on a sketch. The sketch keeps the picture inside its own JSON, so it is made small first. */
const MAX_SIDE = 1024;

export type Picture = { dataUrl: string; width: number; height: number };

/**
 * Reads a picture file into a data URL the drawing library accepts (PNG, JPEG, WebP or GIF), scaled down to at most 1024 pixels on its
 * longest side. A browser that cannot write WebP gives back PNG, which is accepted too.
 */
export async function readPicture(file: Blob): Promise<Picture> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D rendering is unavailable");
    ctx.drawImage(bitmap, 0, 0, width, height);
    return { dataUrl: canvas.toDataURL("image/webp", 0.85), width, height };
  } finally {
    bitmap.close();
  }
}
