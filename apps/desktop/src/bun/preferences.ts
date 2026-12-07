import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** `client`: only servers elsewhere (nothing runs on this computer). `local`: this app runs a Zetta server of its own as well. */
export type Mode = "client" | "local";
export const MODES: readonly Mode[] = ["client", "local"];
export const isMode = (value: unknown): value is Mode => MODES.includes(value as Mode);

/**
 * What the person chose about how this app is used. A file that cannot be read is moved aside and the choice is asked again; nothing here
 * is a secret, but it is private to the user like the rest of the app's files.
 */
export function createPreferences(file: string, now: () => number = Date.now) {
  let mode: Mode | undefined;
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { mode?: unknown };
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error("not an object");
      if (parsed.mode !== undefined && !isMode(parsed.mode)) throw new Error("unknown mode");
      mode = parsed.mode;
    } catch {
      renameSync(file, `${file}.unreadable-${now()}`);
    }
  }
  return {
    /** What the person chose, or undefined before they have. */
    mode: (): Mode | undefined => mode,
    setMode(next: Mode) {
      mode = next;
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const temp = `${file}.tmp`;
      writeFileSync(temp, `${JSON.stringify({ version: 1, mode }, null, 2)}\n`, { mode: 0o600 });
      renameSync(temp, file);
    },
  };
}
export type Preferences = ReturnType<typeof createPreferences>;
