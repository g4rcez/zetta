import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { isInstallableEngine } from "@zetta/core/engine-install";
import { useState } from "react";

import { BotIdentity } from "@/components/bot-identity";
import { Button } from "@/components/ui";
import { errorMessage } from "../chat/chat-client";
import { chatQueries } from "../chat/chat-queries";
import { harnessQueries, type Harness } from "../studio/studio-queries";
import { engineInstallApi, engineInstallQueries } from "./engine-install-api";

/** A command the person copies and runs themselves. */
function Command({ text }: { text: string }) {
  return (
    <code className="block overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs whitespace-pre select-all">
      {text}
    </code>
  );
}

/** Zetta can download it here: the administrator installs, anybody else asks them. */
function Download({ harness }: { harness: Harness }) {
  const { data } = useQuery(engineInstallQueries.rights());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const setup = harness.setup!;
  if (!data) return null;
  const act = async (what: "install" | "request") => {
    setBusy(true);
    setError(undefined);
    try {
      await engineInstallApi[what](harness.harness);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (setup.phase === "installing")
    return (
      <p role="status" className="text-pretty">
        Downloading {harness.label}… This can take a few minutes. You may leave this page.
      </p>
    );
  const asked = isInstallableEngine(harness.harness) && data.requested.includes(harness.harness);
  return (
    <div className="space-y-2">
      {setup.phase === "failed" && setup.error && (
        <p role="alert" className="text-pretty text-destructive">
          {setup.error}
        </p>
      )}
      {data.may === "install" ? (
        <>
          <p className="text-pretty text-muted-foreground">
            Zetta downloads the official {harness.label} program, checks it against the published
            checksum and keeps it in its own folder. Everyone on this server can then use it.
          </p>
          <Button type="button" size="sm" disabled={busy} onClick={() => void act("install")}>
            {setup.phase === "failed" ? "Try again" : `Install ${harness.label}`}
          </Button>
          {setup.phase === "failed" && setup.command && (
            <>
              <p className="text-muted-foreground">Or install it yourself on the server:</p>
              <Command text={setup.command} />
            </>
          )}
        </>
      ) : asked ? (
        <p role="status" className="text-pretty text-muted-foreground">
          You asked the administrator. Catch up tells you when it is installed.
        </p>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void act("request")}
        >
          Ask the administrator to install it
        </Button>
      )}
      {error && (
        <p role="alert" className="text-pretty text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** The step before signing in, shown while the server does not have the engine. */
export function EngineInstallStep({ harness }: { harness: Harness }) {
  const setup = harness.setup;
  // With no command of its own there is nothing to add to the sentence the engine's row already says.
  if (!setup || (setup.way !== "button" && !setup.command)) return null;
  return (
    <section aria-label={`Install ${harness.label}`} className="space-y-2 text-sm">
      {setup.way === "button" ? (
        <Download harness={harness} />
      ) : (
        <>
          <p className="text-pretty text-muted-foreground">
            {setup.way === "image"
              ? "Whoever runs the server rebuilds the image, from the Zetta folder:"
              : "Whoever runs the server types this on that computer:"}
          </p>
          <Command text={setup.command!} />
        </>
      )}
    </section>
  );
}

/** The install step of one engine named by id (onboarding and the new-bot wizard). Nothing while it is installed. */
export function EngineInstallFor({ engine }: { engine: string }) {
  const { data } = useQuery(harnessQueries.list());
  const harness = data?.find((h) => h.harness === engine);
  if (!harness?.setup) return null;
  return (
    <div className="space-y-2 rounded-lg border bg-card p-4">
      <p className="text-sm font-medium">{harness.label} is not installed on this server</p>
      {harness.guidance && <p className="text-sm text-muted-foreground">{harness.guidance}</p>}
      <EngineInstallStep harness={harness} />
    </div>
  );
}

/** The last step: the bots that run on this engine, each one a message away from being tried. */
export function BotsOnEngine({ engine, label }: { engine: string; label: string }) {
  const { data } = useQuery(chatQueries.bots());
  const bots = data?.filter((b) => b.harness === engine) ?? [];
  if (!bots.length) return null;
  return (
    <section aria-label={`Bots on ${label}`} className="space-y-1 text-sm">
      <p className="text-muted-foreground">These bots run on it. Send one a message to try it:</p>
      <ul className="space-y-1">
        {bots.map((bot) => (
          <li key={bot.id}>
            <Link
              to="/chat/{-$chatId}"
              params={{ chatId: "new" }}
              search={{ bot: bot.id }}
              className="inline-flex max-w-full rounded-md px-1 py-1 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
            >
              <BotIdentity bot={bot} size={24} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
