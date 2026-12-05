import { t } from "@/i18n";
import type { PlaygroundFile } from "./playground-api";

/** The same rules as the server (`FILE_PATH`); the server decides, this only saves a round trip. */
export function pathProblem(
  path: string,
  existing: readonly { path: string }[],
): string | undefined {
  if (existing.some((f) => f.path === path)) return t("playground:file.exists", { path });
  if (path.length > 300) return t("playground:file.tooLong");
  if (path.startsWith("/") || path.split("/").some((s) => s === "" || s === "." || s === ".."))
    return t("playground:file.relative");
  if (path === "out" || path.startsWith("out/")) return t("playground:file.outReserved");
  if (path === "inputs.json") return t("playground:file.inputsReserved");
  return undefined;
}

/**
 * Renames a file. The entry follows its file. Imports in other files are not changed: the person edits them.
 * Returns the sentence that says why the new path is not allowed, or the new files and entry.
 */
export function renameFile(
  draft: { files: PlaygroundFile[]; entry: string },
  from: string,
  to: string,
): { problem: string } | { files: PlaygroundFile[]; entry: string } {
  const problem = pathProblem(
    to,
    draft.files.filter((f) => f.path !== from),
  );
  if (problem) return { problem };
  return {
    files: draft.files.map((f) => (f.path === from ? { ...f, path: to } : f)),
    entry: draft.entry === from ? to : draft.entry,
  };
}
