/** Shrinks a picture in the browser before it is uploaded. Any failure returns the original: the server still checks the bytes. */

export const MAX_EDGE = 2048;
const QUALITY = 0.82;
/** A file this small that already fits is not worth re-encoding. */
const SMALL_ENOUGH = 300 * 1024;
const EXTENSIONS: Record<string, string> = { "image/webp": "webp", "image/jpeg": "jpg" };

/** The size that keeps the proportions with the long edge at most `max`. Never upscales. */
export function fitWithin(width: number, height: number, max = MAX_EDGE) {
  const scale = Math.min(1, max / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export const renamed = (name: string, mime: string) =>
  `${(name || "image").replace(/\.[a-z0-9]+$/i, "")}.${EXTENSIONS[mime] ?? "img"}`;

export const pickSmaller = (original: File, candidate: File) =>
  candidate.size < original.size ? candidate : original;

/** A canvas keeps only the first frame, so animated pictures (GIF, APNG, animated WebP) must go as they are. */
async function isAnimated(file: File) {
  if (file.type === "image/gif") return true;
  if (file.type !== "image/png" && file.type !== "image/webp") return false;
  // Latin-1 keeps one character per byte. Both markers sit in the header, before the pixel data.
  const head = new TextDecoder("latin1").decode(await file.slice(0, 64 * 1024).arrayBuffer());
  if (file.type === "image/png") return head.split("IDAT")[0]!.includes("acTL");
  return head.slice(12, 16) === "VP8X" && (head.charCodeAt(20) & 0x02) !== 0;
}

async function encode(bitmap: ImageBitmap, width: number, height: number, type: string) {
  const canvas =
    typeof OffscreenCanvas === "undefined"
      ? Object.assign(document.createElement("canvas"), { width, height })
      : new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d") as CanvasRenderingContext2D | null;
  if (!context) return null;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, width, height);
  if ("convertToBlob" in canvas) return canvas.convertToBlob({ type, quality: QUALITY });
  return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, QUALITY));
}

export async function compactImage(file: File): Promise<File> {
  let bitmap: ImageBitmap | undefined;
  try {
    if (await isAnimated(file)) return file;
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const { width, height } = fitWithin(bitmap.width, bitmap.height);
    if (width === bitmap.width && height === bitmap.height && file.size < SMALL_ENOUGH) return file;
    let blob = await encode(bitmap, width, height, "image/webp");
    // A browser that cannot write WebP answers with another type. JPEG only replaces JPEG, so transparency is never lost.
    if (blob?.type !== "image/webp" && file.type === "image/jpeg")
      blob = await encode(bitmap, width, height, "image/jpeg");
    // Anything else is the browser's PNG fallback.
    if (!blob || !(blob.type in EXTENSIONS)) return file;
    return pickSmaller(file, new File([blob], renamed(file.name, blob.type), { type: blob.type }));
  } catch {
    return file;
  } finally {
    bitmap?.close();
  }
}
