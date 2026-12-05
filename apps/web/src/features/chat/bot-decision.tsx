import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { SearchBotSelect } from "@/components/bot-picker-pages";
import { t, useTranslation } from "@/i18n";
import { Button, Checkbox, Input, Select } from "@/components/ui";
import { MentionTextarea } from "./mention";
import { LayaOffNote } from "../studio/laya-switch";

import {
  ApiError,
  chatClient,
  errorMessage,
  type Bot,
  type DecisionConfig,
  type DecisionOption,
  type Route,
} from "./chat-client";
import { chatQueries } from "./chat-queries";
import { useBotsById } from "./use-bots";

const ACTION_KEY = {
  respond: "decision.actions.respond",
  ask_user: "decision.actions.ask_user",
  delegate: "decision.actions.delegate",
  stop: "decision.actions.stop",
} as const satisfies Record<DecisionOption["action"], string>;

/** The form of a bot that has no routing yet. Built when shown, for the reply, which a person reads in the chat. */
const blank = (): DecisionConfig => ({
  enabled: false,
  // Not translated: sent to the decision model as written.
  question: "What does this message need?",
  minConfidencePct: 60,
  options: [
    // Not translated: the decision model reads the option names and descriptions to choose.
    { label: "Normal request", description: "A regular question or task", action: "respond" },
    {
      // Not translated: the decision model reads it.
      label: "Off limits",
      // Not translated: the decision model reads it.
      description: "Something this bot should not handle",
      action: "stop",
      reply: t("chat:decision.cannotHelp"),
    },
  ],
});

export function describeRoute(r: Route, bots: Bot[]): string {
  const choice = r.choice ?? "";
  if (r.action === "respond")
    return r.reason === "unavailable"
      ? t("chat:decision.route.loading")
      : r.reason === "uncertain"
        ? r.confidence !== undefined
          ? t("chat:decision.route.uncertainPercent", {
              percent: Math.round(r.confidence * 100),
            })
          : t("chat:decision.route.uncertain")
        : r.reason === "disabled"
          ? t("chat:decision.route.disabled")
          : t("chat:decision.route.answers", { choice });
  if (r.action === "delegate") {
    const bot = bots.find((b) => b.id === r.targetBotId)?.name;
    return bot !== undefined
      ? t("chat:decision.route.delegates", { choice, bot })
      : t("chat:decision.route.delegatesAnother", { choice });
  }
  const reply = r.reply ?? "";
  return r.action === "stop"
    ? t("chat:decision.route.stops", { choice, reply })
    : t("chat:decision.route.asks", { choice, reply });
}

/** Decision routing (Laya) for a bot the user owns. */
export function BotDecision({ bot }: { bot: Bot }) {
  const { t } = useTranslation(["chat", "common"]);
  const { data, error } = useQuery(chatQueries.decisionConfig(bot.id));
  if (data === undefined)
    return (
      <section aria-label={t("decision.title")} className="rounded-lg border bg-card p-4">
        <h3 className="text-base font-semibold tracking-tight">{t("decision.title")}</h3>
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {errorMessage(error)}
          </p>
        ) : (
          <p className="text-xs">{t("common:loading")}</p>
        )}
      </section>
    );
  // The form keeps its own draft: a refetch must never replace what the person is typing.
  return <DecisionForm key={bot.id} bot={bot} initial={data ?? blank()} />;
}

function DecisionForm({ bot, initial }: { bot: Bot; initial: DecisionConfig }) {
  const { t } = useTranslation(["chat"]);
  const qc = useQueryClient();
  const [cfg, setCfg] = useState<DecisionConfig>(initial);
  const [status, setStatus] = useState<string>();
  const [error, setError] = useState<string>();
  const [text, setText] = useState("");
  const [route, setRoute] = useState<Route>();
  const setOpt = (i: number, p: Partial<DecisionOption>) =>
    setCfg({ ...cfg, options: cfg.options.map((o, k) => (k === i ? { ...o, ...p } : o)) });
  // The bots an option or a preview hands over to, read by id for their names.
  const targets = useBotsById([...cfg.options.map((o) => o.targetBotId), route?.targetBotId]);
  // A decision-only bot (harness "decision") has no AI: its model picks an option and the option's reply is the whole answer.
  const only = bot.harness === "decision";
  const engine = only ? (bot.model === "jev" ? "jev" : "laya") : (cfg.backend ?? "laya");
  const labels = cfg.options.map((o) => o.label.trim());
  const problem =
    cfg.options.length < 2
      ? t("decision.problem.twoOptions")
      : labels.some((l) => !l) || cfg.options.some((o) => !o.description.trim())
        ? t("decision.problem.incomplete")
        : new Set(labels).size !== labels.length
          ? t("decision.problem.duplicate")
          : cfg.options.some((o) => o.action === "delegate" && !o.targetBotId)
            ? t("decision.problem.noTarget")
            : only && cfg.options.some((o) => o.action !== "delegate" && !o.reply?.trim())
              ? t("decision.problem.noReply")
              : undefined;
  async function save() {
    setError(undefined);
    setStatus(undefined);
    const clean: DecisionConfig = {
      ...cfg,
      enabled: only || cfg.enabled,
      backend: engine,
      options: cfg.options.map((o) => ({
        label: o.label.trim(),
        description: o.description.trim(),
        action: o.action,
        ...(o.action === "delegate" ? { targetBotId: o.targetBotId } : {}),
        ...(o.action === "ask_user" || o.action === "stop" || (only && o.action === "respond")
          ? { reply: o.reply ?? "" }
          : {}),
      })),
    };
    try {
      const saved = await chatClient.saveDecisionConfig(bot.id, clean);
      setCfg(saved);
      qc.setQueryData(chatQueries.decisionConfig(bot.id).queryKey, saved);
      setStatus(t("decision.saved"));
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  async function preview() {
    setError(undefined);
    setRoute(undefined);
    try {
      setRoute(await chatClient.previewDecision(bot.id, text));
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 503 ? t("decision.route.loading") : errorMessage(e),
      );
    }
  }
  return (
    <section aria-label={t("decision.title")} className="space-y-4 rounded-xl border bg-card p-5">
      <h3 className="font-medium">{t("decision.title")}</h3>
      <p className="text-xs text-muted-foreground">
        {only
          ? t("decision.noAi", { engine: engine === "jev" ? "Jev" : "Laya" })
          : t("decision.intro")}
      </p>
      {engine === "laya" && <LayaOffNote />}
      {!only && (
        <>
          <Checkbox
            checked={cfg.enabled}
            onChange={(e) => setCfg({ ...cfg, enabled: e.target.checked })}
          >
            {t("decision.use")}
          </Checkbox>
          <Select
            title={t("decision.engine")}
            container="ml-2 rounded-md border bg-muted/40 px-1"
            required={false}
            value={cfg.backend ?? "laya"}
            onChange={(e) => setCfg({ ...cfg, backend: e.target.value as "laya" | "jev" })}
            options={[
              { value: "laya", label: t("decision.laya") },
              { value: "jev", label: t("decision.jev") },
            ]}
          />
        </>
      )}
      {engine === "jev" && <p className="text-xs text-muted-foreground">{t("decision.jevNote")}</p>}
      <Input
        title={t("decision.question")}
        value={cfg.question}
        maxLength={300}
        onChange={(e) => setCfg({ ...cfg, question: e.target.value })}
      />
      <Input
        title={t("decision.confidence")}
        container="w-24"
        type="number"
        min={0}
        max={100}
        value={cfg.minConfidencePct}
        onChange={(e) =>
          setCfg({
            ...cfg,
            minConfidencePct: Math.min(100, Math.max(0, Math.round(Number(e.target.value) || 0))),
          })
        }
      />
      <ol className="space-y-2">
        {cfg.options.map((o, i) => (
          <li key={i} className="space-y-1 rounded-md border bg-card p-3">
            <div className="grid gap-1 sm:grid-cols-2">
              <Input
                title={t("decision.optionName", { number: i + 1 })}
                value={o.label}
                maxLength={60}
                onChange={(e) => setOpt(i, { label: e.target.value })}
              />
              <Select
                title={t("decision.thenDo")}
                required={false}
                value={o.action}
                onChange={(e) => setOpt(i, { action: e.target.value as DecisionOption["action"] })}
                options={(Object.keys(ACTION_KEY) as DecisionOption["action"][]).map((a) => ({
                  value: a,
                  label: t(ACTION_KEY[a]),
                }))}
              />
            </div>
            <Input
              title={t("decision.when")}
              value={o.description}
              maxLength={200}
              onChange={(e) => setOpt(i, { description: e.target.value })}
            />
            {o.action === "delegate" && (
              <SearchBotSelect
                label={t("decision.handOver")}
                without={bot.id}
                value={o.targetBotId ?? ""}
                onChange={(botId) => setOpt(i, { targetBotId: botId || undefined })}
                placeholder={t("decision.chooseBot")}
              />
            )}
            {(o.action === "ask_user" ||
              o.action === "stop" ||
              (only && o.action === "respond")) && (
              <Input
                title={t("decision.reply")}
                value={o.reply ?? ""}
                maxLength={1000}
                onChange={(e) => setOpt(i, { reply: e.target.value })}
              />
            )}
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={cfg.options.length <= 2}
              onClick={() => setCfg({ ...cfg, options: cfg.options.filter((_, k) => k !== i) })}
            >
              {t("decision.removeOption", { number: i + 1 })}
            </Button>
          </li>
        ))}
      </ol>
      {problem && <p className="text-xs text-destructive">{problem}</p>}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={cfg.options.length >= 8}
          onClick={() =>
            setCfg({
              ...cfg,
              options: [...cfg.options, { label: "", description: "", action: "respond" }],
            })
          }
        >
          {t("decision.addOption")}
        </Button>
        <Button type="button" size="sm" disabled={!!problem} onClick={() => void save()}>
          {t("decision.save")}
        </Button>
      </div>
      <div className="space-y-1 rounded-md border bg-card p-3">
        <MentionTextarea
          title={t("decision.previewTitle")}
          className="mt-0.5"
          value={text}
          onChange={setText}
          rows={2}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!text.trim()}
          onClick={() => void preview()}
        >
          {t("decision.preview")}
        </Button>
        {route && (
          <p role="status" className="text-xs">
            {describeRoute(route, targets.bots)}
          </p>
        )}
      </div>
      <p role="status" className="text-xs">
        {status}
      </p>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
