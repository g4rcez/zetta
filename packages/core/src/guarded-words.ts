/**
 * Commands that always need an extra yes, whatever was allowed before: deletes, root and mail. The desktop app asks the person at the
 * computer for them (and refuses to run one from another device without an explicit confirmation); the server only uses the same list to
 * ask for that confirmation before it sends anything. Erasable syntax only: the server and the desktop app both import this file.
 */
export const GUARDED = [
  "rm",
  "rmdir",
  "shred",
  "unlink",
  "sudo",
  "mail",
  "sendmail",
  "del",
  "rd",
  "format",
  "diskpart",
] as const;

/** The guarded commands a command line names, anywhere in it (after `;`, `&&`, `|`, `$(`, a path or `sudo`). Best effort, like a shell rule. */
export function guardedWords(command: string): string[] {
  return GUARDED.filter((word) => new RegExp(`(^|[^\\w.-])${word}(?![\\w.-])`, "i").test(command));
}
