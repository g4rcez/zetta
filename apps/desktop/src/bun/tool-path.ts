import { delimiter, join } from "node:path";

// An app opened from the Finder or a desktop launcher gets a short PATH, so the programs a person installed from their terminal (the
// engines bots run: claude, codex) would read as missing. This builds the PATH their terminal would have.

type Env = Record<string, string | undefined>;
/** Runs a command and gives what it printed, or undefined when it failed or took too long. */
export type Capture = (argv: string[], env: Env) => Promise<string | undefined>;

const MARK = "__ZETTA_PATH__";

const capture: Capture = async (argv, env) => {
  try {
    const child = Bun.spawn(argv, {
      env: env as Record<string, string>,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    // A startup file that waits for input or a network must not hold the app's start.
    const timer = setTimeout(() => child.kill(9), 4_000);
    const text = await new Response(child.stdout as ReadableStream).text();
    const code = await child.exited;
    clearTimeout(timer);
    return code === 0 ? text : undefined;
  } catch {
    return undefined;
  }
};

/** Where command line tools are usually put, for a shell that does not answer. */
const usual = (home: string | undefined) => [
  ...(home
    ? [join(home, ".local", "bin"), join(home, ".claude", "local"), join(home, ".bun", "bin")]
    : []),
  "/opt/homebrew/bin",
  "/usr/local/bin",
];

/** The PATH of the person's login shell, then the one this process has, then the usual folders; each folder once. */
export async function toolPath(
  env: Env,
  run: Capture = capture,
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  if (platform === "win32") return env.PATH ?? "";
  let fromShell = "";
  if (env.SHELL) {
    // Printed after a mark: startup files may write their own lines first.
    const said = await run([env.SHELL, "-ilc", `printf '%s%s' ${MARK} "$PATH"`], env);
    const at = said?.lastIndexOf(MARK) ?? -1;
    if (at >= 0) fromShell = said!.slice(at + MARK.length).split("\n")[0]!;
  }
  const folders = [
    ...fromShell.split(delimiter),
    ...(env.PATH ?? "").split(delimiter),
    ...usual(env.HOME),
  ].filter((folder) => folder.startsWith("/"));
  return [...new Set(folders)].join(delimiter);
}
