import { readFileSync } from "node:fs";
import type { Plugin } from "vite-plus";

const LOGO = new URL("../src/assets/logo.svg", import.meta.url);

/** Puts the logo inside `index.html`, so the splash is complete with the page's first bytes and waits for no other request. */
export function zettaBootLogo(): Plugin {
  return {
    name: "zetta-boot-logo",
    transformIndexHtml: (html) =>
      html.replace("<!-- boot-logo -->", () => readFileSync(LOGO, "utf8").trim()),
  };
}
