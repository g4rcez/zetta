import { createHash } from "node:crypto";

/**
 * A card that lets a saved script run on the server host is bound to the code the person saw. The card keeps a digest of the playground
 * as it was when the card was raised; Approve runs the script only while the playground still has that digest.
 */
type Reviewed = {
  title: string;
  language: string;
  runner: string;
  entry: string;
  files: readonly { path: string; content: string }[];
};

/** Characters of the entry file the card shows. A longer file ends in a marker that says how much was left out. */
export const CODE_SHOWN = 4_000;

/**
 * SHA-256 over what decides what runs: language, runner, entry file and every file (sorted by path). Each part carries its length,
 * so two different sets of files can never read as the same bytes.
 */
export function codeDigest(p: Reviewed): string {
  const hash = createHash("sha256");
  const part = (text: string) => hash.update(`${text.length}:${text}\0`);
  for (const text of [p.language, p.runner, p.entry]) part(text);
  for (const f of [...p.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    part(f.path);
    part(f.content);
  }
  return hash.digest("hex");
}

/** What the card shows for one script: its title, where it runs, the entry file and the start of its text. Nothing is cut without a marker. */
export function codeShown(p: Reviewed): string {
  const entry = p.files.find((f) => f.path === p.entry);
  const text = entry?.content ?? "";
  const cut =
    text.length > CODE_SHOWN
      ? `${text.slice(0, CODE_SHOWN)}\n… ${text.length - CODE_SHOWN} more characters`
      : text;
  const others = p.files.filter((f) => f.path !== p.entry).map((f) => f.path);
  return [
    `Run “${p.title}” on the server (${p.runner} runner), entry file ${p.entry}:`,
    cut,
    ...(others.length ? [`Other files it can read (not shown): ${others.join(", ")}`] : []),
  ].join("\n");
}
