// `zetta audit verify <file>`: checks an activity pack (Studio > Governance > Export) from nothing but the file. The chain of seals, every
// signature and every sealed day's events are recomputed here with the same code the server uses, so a pack can be checked on a computer
// that has no access to the server.
import { readFile } from "node:fs/promises";
import { verifyPack, type AuditPack } from "@zetta/core/audit-seal";

export const AUDIT_HELP = `Usage: zetta audit verify <file>

  verify   Check an activity pack exported from Studio > Governance. Exits 0 when the pack is intact, 1 when something does not match,
           and 2 when the file cannot be read as a pack

A pack is the sealed activity trail of one workspace: its events, the daily seals that chain them together, and the public key that
signed them. Events newer than the last seal are listed as "not sealed yet" and do not fail the check.`;

const isPack = (value: unknown): value is AuditPack => {
  const p = value as Partial<AuditPack> | null;
  return (
    !!p &&
    typeof p === "object" &&
    p.version === 1 &&
    typeof p.workspaceId === "string" &&
    Array.isArray(p.events) &&
    Array.isArray(p.seals) &&
    Array.isArray(p.keys)
  );
};

export async function runAudit(
  args: string[],
  say: (line: string) => void,
  read: (path: string) => Promise<string> = (path) => readFile(path, "utf8"),
): Promise<number> {
  const [command, file] = args;
  if (command !== "verify" || !file || args.includes("--help")) {
    say(AUDIT_HELP);
    return command === "verify" && args.includes("--help") ? 0 : 1;
  }
  let pack: unknown;
  try {
    pack = JSON.parse(await read(file));
  } catch {
    say(`Cannot read ${file} as an activity pack.`);
    return 2;
  }
  if (!isPack(pack)) {
    say(`${file} is not an activity pack.`);
    return 2;
  }
  let result;
  try {
    result = verifyPack(pack);
  } catch {
    say(`${file} is not an activity pack.`);
    return 2;
  }
  say(`${result.sealsChecked} seals and ${result.eventsChecked} events checked.`);
  for (const f of result.findings) {
    const label = f.code === "event_unsealed" ? "not sealed yet" : f.code;
    say(`  ${label}: ${f.message}`);
  }
  say(result.ok ? "The pack is intact." : "The pack does NOT match its seals.");
  return result.ok ? 0 : 1;
}
