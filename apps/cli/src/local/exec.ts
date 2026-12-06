// Runs a program on this computer and returns what it printed. Everything in apps/cli/src/local takes an `Exec`, so a test plays git,
// docker and install.sh without starting any of them.

export type ExecOptions = {
  cwd?: string;
  /** Added to the environment of this program. */
  env?: Record<string, string>;
  /** Each line of output (stdout and stderr), as it comes. */
  onLine?: (line: string) => void;
};
export type ExecResult = { code: number; out: string };
export type Exec = (command: readonly string[], options?: ExecOptions) => Promise<ExecResult>;

async function pump(stream: ReadableStream<Uint8Array> | null, onLine: (line: string) => void) {
  if (!stream) return;
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of stream) {
    rest += decoder.decode(chunk, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) onLine(line);
  }
  if (rest) onLine(rest);
}

/** The real thing. A program that cannot start (it is not installed) ends with code 127 and says why, instead of throwing. */
export const exec: Exec = async (command, options = {}) => {
  const lines: string[] = [];
  const take = (line: string) => {
    lines.push(line);
    options.onLine?.(line);
  };
  try {
    const child = Bun.spawn([...command], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    await Promise.all([pump(child.stdout, take), pump(child.stderr, take)]);
    return { code: await child.exited, out: lines.join("\n") };
  } catch (error) {
    const line = `${command[0]}: ${(error as Error).message}`;
    take(line);
    return { code: 127, out: line };
  }
};
