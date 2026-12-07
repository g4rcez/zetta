// The other transport: this computer is the server. The updater that runs on a VPS reuses the commands of the CLI, which talk to a `Remote`;
// this one runs their scripts here instead of over SSH. A step that asks for root goes through `sudo -n`, as it does over SSH, so the account
// that runs it needs the same passwordless sudo the admin login of a bootstrap has.
import { quote, type Step } from "./shell";
import type { Elevation, Remote } from "./ssh";

const NOT_HERE = "This runs on the server itself: it has no terminal to hand over.";

export function createLocalRemote(user: string): Remote {
  const elevate = (as: Elevation) => (as === "root" && user !== "root" ? ["sudo", "-n"] : []);
  return {
    user,
    async probe() {
      if (user === "root") return true;
      const child = Bun.spawn(["sudo", "-n", "true"], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
      return (await child.exited) === 0;
    },
    async run(step: Step, as = "self") {
      const child = Bun.spawn([...elevate(as), "bash", "-s"], {
        stdin: new TextEncoder().encode(step.script),
        stdout: "inherit",
        stderr: "inherit",
      });
      return child.exited;
    },
    async capture(command, as = "self") {
      const child = Bun.spawn([...elevate(as), "bash", "-c", command], {
        stdin: "ignore",
        stdout: "pipe",
        stderr: "inherit",
      });
      const output = await new Response(child.stdout).text();
      const status = await child.exited;
      if (status !== 0) throw new Error(`The command failed with status ${status}.`);
      return output.trim();
    },
    async interactive() {
      throw new Error(NOT_HERE);
    },
    async upload(folder, destination) {
      // Hard links first: the release is on the same disk as the build folder, and the build folder is deleted right after.
      const linked = await Bun.spawn(
        ["bash", "-c", `cp -al ${quote(`${folder}/.`)} ${quote(`${destination}/`)} 2>/dev/null`],
        {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        },
      ).exited;
      if (linked === 0) return;
      const copied = await Bun.spawn(["cp", "-a", `${folder}/.`, `${destination}/`], {
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
      }).exited;
      if (copied !== 0) throw new Error(`Copying the release failed with status ${copied}.`);
    },
    async download() {
      throw new Error(NOT_HERE);
    },
    async close() {},
  };
}
