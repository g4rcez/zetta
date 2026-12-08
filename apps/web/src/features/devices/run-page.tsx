import { ArrowLeftIcon, StopIcon, TerminalWindowIcon } from "@phosphor-icons/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { guardedWords } from "@zetta/core/guarded-words";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { PageFrame, PageHeader } from "@/components/page-header";
import { Button, Input, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { toast } from "@/lib/notify";
import { flatItems } from "@/lib/page";
import { errorMessage } from "../chat/chat-client";
import { ConfirmButton } from "../shared/ui";
import { computerQueries } from "../studio/studio-queries";
import { runApi, type RunEnd } from "./run-api";
import { RunOutput } from "./run-output";
import type { RunSearch } from "./run-search";

/**
 * 16px on a phone, whatever the field library says: its size class outranks the app's own `pointer: coarse` rule (index.css), and iOS
 * zooms the whole page when a field under 16px takes focus. Scoped to touch screens, so a desktop keeps the usual size.
 */
const PHONE_FIELD = "[@media(pointer:coarse)]:text-base!";

/** One line for how a command ended: its exit code, who stopped it, or why it never ran. */
function endText(end: RunEnd, t: (key: string, options?: Record<string, unknown>) => string) {
  if (end.status === "done") return t("devices:run.end.done", { code: end.exitCode });
  if (end.status === "refused") return t(`devices:run.end.refused_${end.refused ?? "off"}`);
  return t(`devices:run.end.${end.status}`);
}

/**
 * Runs a command from this device: on one of the person's computers (it runs there, as them, in their home folder, and prints as it goes)
 * or in the server's sandbox (its output comes when it ends). A computer takes commands only while its switch for the other devices is
 * on; a command that deletes, uses root or sends mail asks for one more yes, here and again at the computer.
 */
export function RunPage({
  search,
  setSearch,
}: {
  search: RunSearch;
  setSearch: (patch: Partial<RunSearch>, options?: { replace?: boolean }) => void;
}) {
  const { t } = useTranslation(["devices", "common"]);
  const list = useInfiniteQuery(computerQueries.devices());
  const computers = list.data ? flatItems(list.data) : [];
  const firstUsable = computers.find((d) => d.online && d.ownerAccess);
  const fallback = firstUsable ? `device:${firstUsable.id}` : "server";
  const target = search.on ?? fallback;
  const chosen =
    target === "server" ? undefined : computers.find((d) => `device:${d.id}` === target);
  // Why the chosen place cannot take a command right now, or null.
  const blocked =
    target === "server"
      ? null
      : list.isPending
        ? "loading"
        : !chosen
          ? "missing"
          : !chosen.online
            ? "offline"
            : !chosen.ownerAccess
              ? "off"
              : null;

  const [command, setCommand] = useState("");
  const [runId, setRunId] = useState<string>();
  const [end, setEnd] = useState<RunEnd | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string>();
  const running = runId !== undefined && end === null;
  const guarded = guardedWords(command);
  const ready = command.trim().length > 0 && blocked === null && !starting && !running;

  async function start(confirm?: "guarded") {
    setStarting(true);
    setError(undefined);
    setEnd(null);
    setRunId(undefined);
    try {
      setRunId((await runApi.start({ target, command, ...(confirm && { confirm }) })).runId);
    } catch (e) {
      setError(errorMessage(e, t("run.startError")));
    } finally {
      setStarting(false);
    }
  }
  async function stop() {
    if (!runId) return;
    try {
      await runApi.stop(runId);
    } catch (e) {
      toast.error(errorMessage(e, t("run.stopError")));
    }
  }

  const places = [
    ...computers.map((d) => ({
      value: `device:${d.id}`,
      label: d.online
        ? d.ownerAccess
          ? d.name
          : `${d.name} (${t("run.needsSwitch")})`
        : `${d.name} (${t("run.offline")})`,
    })),
    { value: "server", label: t("run.server") },
  ];

  return (
    <PageFrame width="form">
      <PageHeader
        icon={TerminalWindowIcon}
        title={t("run.title")}
        lede={t("run.intro")}
        actions={
          <Link
            to="/devices"
            className="inline-flex h-8 items-center gap-2 rounded-md border border-field bg-card px-3 text-sm font-medium hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ArrowLeftIcon aria-hidden size={16} />
            {t("run.back")}
          </Link>
        }
      />
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          // A command that needs the extra yes is run from its own button, never by Enter.
          if (ready && guarded.length === 0) void start();
        }}
      >
        <Select
          title={t("run.target")}
          required={false}
          className={PHONE_FIELD}
          value={target}
          onChange={(e) =>
            setSearch(
              { on: e.target.value === fallback ? undefined : e.target.value },
              { replace: true },
            )
          }
          options={places}
        />
        <p className="text-xs text-muted-foreground">
          {blocked
            ? t(`run.blocked.${blocked}`)
            : target === "server"
              ? t("run.serverNote")
              : t("run.computerNote", { name: chosen?.name ?? "" })}
        </p>
        <Input
          title={t("run.command")}
          name="command"
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          maxLength={2_000}
          placeholder={t("run.commandPlaceholder")}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          className={`font-mono ${PHONE_FIELD}`}
        />
        {guarded.length > 0 && (
          <p role="status" className="text-sm text-destructive">
            {t("run.guarded", { words: guarded.join(", ") })}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {guarded.length === 0 ? (
            <Button type="submit" disabled={!ready}>
              {t("run.run")}
            </Button>
          ) : (
            <ConfirmButton
              label={t("run.run")}
              question={t("run.guardedQuestion")}
              confirmLabel={t("run.runAnyway")}
              variant="destructive"
              onConfirm={() => (ready ? start("guarded") : undefined)}
            />
          )}
          {running && (
            <Button type="button" variant="outline" onClick={() => void stop()}>
              <StopIcon aria-hidden size={16} />
              {t("run.stop")}
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </form>
      {runId && (
        <section className="space-y-2" aria-label={t("run.output.label")}>
          <RunOutput url={runApi.outputUrl(runId)} onEnd={setEnd} />
          {end && (
            <p role="status" className="text-sm font-medium">
              {endText(end, t as never)}
              {end.truncated && ` ${t("run.end.truncated")}`}
            </p>
          )}
        </section>
      )}
    </PageFrame>
  );
}
