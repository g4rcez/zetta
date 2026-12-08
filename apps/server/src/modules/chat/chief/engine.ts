import {
  ENGINE_VERSIONS,
  engineSetupPath,
  INSTALLABLE_ENGINES,
  isInstallableEngine,
  type InstallableEngine,
} from "@zetta/core/engine-install";

import { ENGINE_BINARY } from "../../engines/managed";
import { engineSetupOf } from "../../engines/way";
import { isRoot } from "../../identity/access";
import { inspectHarness } from "../harness";
import { HARNESS_LABELS } from "../harnesses";
import { norm, plan } from "./resolve";
import type { ChiefArgs } from "./schemas";
import type { Applied, ApplyCtx, ChiefCtx, Outcome } from "./types";

/** The names a person or a model may use for one engine: its id, its label, and the program it runs ("claude"). */
function find(query: string): InstallableEngine | undefined {
  const wanted = norm(query);
  return INSTALLABLE_ENGINES.find((e) =>
    [e, HARNESS_LABELS[e], ENGINE_BINARY[e]].some((n) => norm(n) === wanted),
  );
}

/** The one sentence for a person who is not root. The same words whatever the action, so the tool says nothing else about the server. */
const ONLY_ROOT =
  "only the person who runs this server (root) can install an agent CLI, and only by asking the Zetta bot directly.";

/**
 * Installing the agent CLIs (Claude Code, Codex, Pi) on the server: it changes what runs for every workspace, so only root asks, and
 * only here, in the Chief (`ADMIN_BOT_KINDS` leaves it out, and the chat service also requires the person's own message in a direct chat:
 * see `askedDirectly`). `list` reads. `install` is a card; the click starts the same download the Studio button starts, with the same
 * pinned version and checksum. Never remembered (`NEVER_REMEMBERED_TOOLS`).
 */
export async function runEngine(ctx: ChiefCtx, a: ChiefArgs<"engine">): Promise<Outcome> {
  if (!ctx.deps.engines) return { error: "installing agent CLIs is not available on this server." };
  if (ctx.who.kind !== "chief" || !isRoot(ctx.actor)) return { error: ONLY_ROOT };

  if (a.action === "list") {
    const rows = await Promise.all(
      INSTALLABLE_ENGINES.map(async (e) => {
        const info = await inspectHarness(e);
        const setup = info.installed ? null : engineSetupOf(e);
        return {
          engine: e,
          label: HARNESS_LABELS[e],
          installed: info.installed,
          version: info.version,
          // `button`: a card installs it; otherwise `command` is what the person types on the computer.
          ...(setup
            ? {
                canInstallHere: setup.way === "button",
                phase: setup.phase,
                ...(setup.error ? { error: setup.error } : {}),
                ...(setup.way !== "button" && setup.command ? { command: setup.command } : {}),
              }
            : {}),
        };
      }),
    );
    return { read: `engine.list:\n${JSON.stringify(rows)}` };
  }

  const engine = find(a.engine);
  if (!engine)
    return {
      error: `Zetta cannot install "${a.engine}". It installs ${INSTALLABLE_ENGINES.map((e) => HARNESS_LABELS[e]).join(", ")}.`,
    };
  const label = HARNESS_LABELS[engine];
  if ((await inspectHarness(engine)).installed) return { error: `${label} is already installed.` };
  const setup = engineSetupOf(engine);
  if (setup.way !== "button")
    return {
      error:
        (setup.way === "image"
          ? `Bot runs happen in a container image that does not have ${label}; rebuilding the image adds it.`
          : `Zetta cannot download ${label} for this server.`) +
        (setup.command ? ` Run on the computer: ${setup.command}` : ""),
    };
  if (setup.phase === "installing") return { error: `${label} is already being downloaded.` };

  return plan(
    `Install ${label} on this server`,
    [
      {
        field: "install",
        from: "not installed",
        to: `${label} ${ENGINE_VERSIONS[engine]}, downloaded from its vendor and checked against the published checksum`,
      },
    ],
    { tool: "engine", op: "install", engine },
  );
}

export async function applyEngine(ctx: ApplyCtx, p: Record<string, unknown>): Promise<Applied> {
  if (!ctx.deps.engines) throw new Error("engine install unavailable");
  const engine = (p as { engine?: unknown }).engine;
  if (!isInstallableEngine(engine)) throw new Error("unknown engine");
  // The service checks root again and starts the download; it answers when the download has started, not when it ends.
  await ctx.deps.engines.install(ctx.actor, engine);
  return `${HARNESS_LABELS[engine]} is downloading. Follow it at ${engineSetupPath(engine)}.`;
}
