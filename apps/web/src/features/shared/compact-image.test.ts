import { afterAll, describe, expect, test } from "bun:test";
import { compactImage, fitWithin, pickSmaller, renamed } from "./compact-image";

const file = (type: string, size: number, name = "photo.jpg") =>
  new File([new Uint8Array(size)], name, { type });

describe("sizes and names", () => {
  test("the long edge shrinks to the limit and keeps the proportions", () => {
    expect(fitWithin(4032, 3024)).toEqual({ width: 2048, height: 1536 });
    expect(fitWithin(3024, 4032)).toEqual({ width: 1536, height: 2048 });
  });
  test("a small picture is never upscaled", () => {
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
  });
  test("the extension follows the new type", () => {
    expect(renamed("IMG_1.HEIC.jpg", "image/webp")).toBe("IMG_1.HEIC.webp");
    expect(renamed("", "image/jpeg")).toBe("image.jpg");
  });
  test("the original stays when the result is not smaller", () => {
    const original = file("image/png", 10);
    expect(pickSmaller(original, file("image/webp", 10))).toBe(original);
  });
});

describe("compactImage", () => {
  const real = { bitmap: globalThis.createImageBitmap, canvas: globalThis.OffscreenCanvas };
  afterAll(() => {
    Object.assign(globalThis, { createImageBitmap: real.bitmap, OffscreenCanvas: real.canvas });
  });

  const drawn: [number, number][] = [];
  /** A fake browser: pictures are 4032x3024, and the canvas writes the types in `writes`, falling back to PNG. */
  function browser(writes: string[], output = 1000) {
    drawn.length = 0;
    Object.assign(globalThis, {
      createImageBitmap: async () => ({ width: 4032, height: 3024, close() {} }),
      OffscreenCanvas: class {
        constructor(width: number, height: number) {
          drawn.push([width, height]);
        }
        getContext() {
          return { drawImage() {} };
        }
        async convertToBlob({ type }: { type: string }) {
          return new Blob([new Uint8Array(output)], {
            type: writes.includes(type) ? type : "image/png",
          });
        }
      },
    });
  }

  test("a large photo comes back as a smaller WebP", async () => {
    browser(["image/webp"]);
    const out = await compactImage(file("image/jpeg", 5_000_000));
    expect([out.type, out.name, out.size]).toEqual(["image/webp", "photo.webp", 1000]);
    expect(drawn[0]).toEqual([2048, 1536]);
  });

  test("without WebP support a JPEG stays JPEG and a PNG is left alone", async () => {
    browser(["image/jpeg"]);
    expect((await compactImage(file("image/jpeg", 5_000_000))).type).toBe("image/jpeg");
    const png = file("image/png", 5_000_000, "shot.png");
    expect(await compactImage(png)).toBe(png);
  });

  test("a result that is not smaller is thrown away", async () => {
    browser(["image/webp"], 600_000);
    const original = file("image/jpeg", 500_000);
    expect(await compactImage(original)).toBe(original);
  });

  test("animated pictures are not touched", async () => {
    browser(["image/webp"]);
    const gif = file("image/gif", 5_000_000, "a.gif");
    const apng = new File(["\x89PNG....acTL....IDAT"], "a.png", { type: "image/png" });
    const webp = new File(["RIFF....WEBPVP8X....\x02..."], "a.webp", { type: "image/webp" });
    for (const f of [gif, apng, webp]) expect(await compactImage(f)).toBe(f);
    expect(drawn).toEqual([]);
  });

  test("a picture the browser cannot decode is sent as it is", async () => {
    browser(["image/webp"]);
    Object.assign(globalThis, {
      createImageBitmap: async () => {
        throw new Error("bad image");
      },
    });
    const broken = file("image/jpeg", 5_000_000);
    expect(await compactImage(broken)).toBe(broken);
  });
});
