import { cpSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

/** Builds the launcher, the one page that ships inside the app, into `dist/` (what `cap sync` copies into both native projects). */
const root = join(import.meta.dir, "..");
const out = join(root, "dist");
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const built = await Bun.build({
  entrypoints: [join(root, "src/launcher/index.ts")],
  outdir: out,
  target: "browser",
  format: "esm",
  minify: true,
});
if (!built.success) {
  for (const log of built.logs) console.error(log);
  process.exit(1);
}
cpSync(join(root, "src/launcher/index.html"), join(out, "index.html"));
cpSync(join(root, "src/launcher/index.css"), join(out, "index.css"));
cpSync(join(root, "../web/src/assets/logo.svg"), join(out, "logo.svg"));
console.log(`launcher built: ${out}`);
