// Draws the installer window's background (apps/desktop/assets/dmg/background.png and background@2x.png) from the Zetta logo.
// The result is committed, so a normal release build needs nothing but macOS; run this only to change the artwork:
//   bun apps/desktop/scripts/make-dmg-background.ts        (needs `rsvg-convert`: brew install librsvg)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DMG_LAYOUT } from "../src/release/dmg-layout";

const here = import.meta.dir;
const logo = readFileSync(join(here, "../../web/public/icons/icon-512.png")).toString("base64");
const { width, height } = DMG_LAYOUT.window;
const mid = width / 2;
const y = DMG_LAYOUT.app.y;
// The arrow leaves a little space after the app icon and before the Applications one.
const from = DMG_LAYOUT.app.x + DMG_LAYOUT.iconSize / 2 + 22;
const to = DMG_LAYOUT.applications.x - DMG_LAYOUT.iconSize / 2 - 22;
const green = "#1f9d57";

const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fcfdfd"/>
      <stop offset="1" stop-color="#eceff2"/>
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#bg)"/>
  <image x="${mid - 87}" y="26" width="64" height="64" xlink:href="data:image/png;base64,${logo}"/>
  <text x="${mid - 13}" y="72" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-size="36" font-weight="700" fill="#1f2933">Zetta</text>
  <text x="${mid}" y="122" text-anchor="middle" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-size="15" fill="#5b6672">Drag Zetta into the Applications folder to install it</text>
  <path d="M ${from} ${y} L ${to - 26} ${y}" stroke="${green}" stroke-width="7" stroke-linecap="round" stroke-dasharray="1 15"/>
  <path d="M ${to - 30} ${y - 17} L ${to} ${y} L ${to - 30} ${y + 17}" fill="none" stroke="${green}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
  <text x="${mid}" y="${height - 34}" text-anchor="middle" font-family="Helvetica Neue, Helvetica, Arial, sans-serif" font-size="12" fill="#8a949e">Then open Zetta from Applications or Launchpad.</text>
</svg>
`;

const work = join(tmpdir(), `zetta-dmg-bg-${process.pid}`);
mkdirSync(work, { recursive: true });
const source = join(work, "background.svg");
writeFileSync(source, svg);
const out = join(here, "../assets/dmg");
mkdirSync(out, { recursive: true });
for (const [scale, name] of [
  [1, "background.png"],
  [2, "background@2x.png"],
] as const) {
  const run = Bun.spawnSync(
    [
      "rsvg-convert",
      "-w",
      String(width * scale),
      "-h",
      String(height * scale),
      source,
      "-o",
      join(out, name),
    ],
    { stderr: "inherit" },
  );
  if (run.exitCode !== 0) throw new Error("rsvg-convert failed (brew install librsvg)");
}
rmSync(work, { recursive: true, force: true });
console.log(`wrote ${out}/background.png and background@2x.png`);
