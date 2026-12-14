import { useEffect } from "react";

import { useTheme } from "@/components/theme-provider";
import { native, nativeKind, rgbToHex } from "@/lib/native";

/** Any CSS colour as `#rrggbb`: the browser paints one pixel with it and the pixel is read back. */
function colorToHex(color: string): string | null {
  const direct = rgbToHex(color);
  if (direct) return direct;
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.fillStyle = "#000";
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
  return a === 0 ? null : rgbToHex(`rgb(${r}, ${g}, ${b})`);
}

/**
 * In the phone app, tells the native side which colour the page paints, so the status bar and the strip at the bottom of the screen
 * follow the theme and the person's colours. It draws nothing, and in a browser it does nothing.
 */
export function NativeChrome() {
  const { resolvedTheme } = useTheme();
  useEffect(() => {
    if (nativeKind() !== "mobile") return;
    const send = () => {
      const hex = colorToHex(getComputedStyle(document.body).backgroundColor);
      if (hex) native.chrome(hex, resolvedTheme === "light" ? "light" : "dark");
    };
    send();
    // The theme and the person's colours are classes and variables on the root element.
    const observer = new MutationObserver(send);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
    return () => observer.disconnect();
  }, [resolvedTheme]);
  return null;
}
