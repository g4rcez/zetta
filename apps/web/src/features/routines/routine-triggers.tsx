import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { LoadMore } from "@/components/load-more";
import { Button, Input } from "@/components/ui";
import { flatItems, pageInfiniteOptions } from "@/lib/page";

import { t, Trans, useTranslation } from "@/i18n";
import { serverOrigin } from "@/lib/server-origin";
import { call, errorMessage } from "../chat/chat-client";
import { Badge, ConfirmButton, Empty } from "../shared/ui";

export type TriggerKind = "webhook" | "gmail" | "home_assistant";
type Trigger = {
  id: string;
  kind: TriggerKind;
  filter: { query?: string; entityId?: string; to?: string };
  status: "active" | "paused" | "failing";
  statusReason: string | null;
};
const KIND_KEY = {
  webhook: "routines:triggers.kind.webhook",
  gmail: "routines:triggers.kind.gmail",
  home_assistant: "routines:triggers.kind.homeAssistant",
} as const satisfies Record<TriggerKind, string>;
const STATUS = {
  active: { labelKey: "routines:triggers.status.active", tone: "success" },
  paused: { labelKey: "routines:triggers.status.paused", tone: "neutral" },
  failing: { labelKey: "routines:triggers.status.failing", tone: "danger" },
} as const satisfies Record<
  Trigger["status"],
  { labelKey: string; tone: "success" | "neutral" | "danger" }
>;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** What started a run, in a few words. The text of a mail or a state comes from outside: it is shown as plain text and cut short. */
export function runOrigin(r: { trigger: string; event?: unknown }): string {
  const event = (r.event ?? {}) as {
    source?: string;
    subject?: string;
    name?: string;
    entityId?: string;
    to?: string;
  };
  switch (r.trigger) {
    case "manual":
      return t("routines:triggers.origin.manual");
    case "recovery":
      return t("routines:triggers.origin.recovery");
    case "webhook":
      return t("routines:triggers.origin.webhook");
    case "event":
      return event.source === "gmail"
        ? t("routines:triggers.origin.newMail", {
            subject: clip(String(event.subject ?? t("routines:triggers.origin.noSubject")), 80),
          })
        : event.source === "home_assistant"
          ? t("routines:triggers.origin.changed", {
              name: clip(
                String(event.name ?? event.entityId ?? t("routines:triggers.origin.aDevice")),
                60,
              ),
              to: clip(String(event.to ?? "?"), 40),
            })
          : t("routines:triggers.origin.event");
    default:
      return t("routines:triggers.origin.scheduled");
  }
}

const webhookUrl = (id: string) => new URL(`/api/routines/hook/${id}`, serverOrigin()).toString();
const curlExample = (id: string, secret: string) =>
  `curl -X POST '${webhookUrl(id)}' \\\n  -H 'Authorization: Bearer ${secret}' \\\n  -H 'Content-Type: application/json' \\\n  -d '{"hello":"world"}'`;

const describe = ({ kind, filter }: Trigger) =>
  kind === "webhook"
    ? t("routines:triggers.describe.webhook")
    : kind === "gmail"
      ? t("routines:triggers.describe.gmail", { query: clip(filter.query ?? "", 80) })
      : t(
          filter.to ? "routines:triggers.describe.changesTo" : "routines:triggers.describe.changes",
          { entity: String(filter.entityId), to: filter.to ?? "" },
        );

/** Extra ways to start a routine, next to its schedule. A paused routine ignores them. */
export function RoutineTriggers({ routineId, paused }: { routineId: string; paused: boolean }) {
  const { t } = useTranslation(["routines", "common"]);
  const qc = useQueryClient();
  const key = ["routines", routineId, "triggers"];
  const base = `/api/routines/${routineId}/triggers`;
  const triggers = useInfiniteQuery(pageInfiniteOptions<Trigger>(key, base));
  const rows = flatItems<Trigger>(triggers.data);
  const [adding, setAdding] = useState<TriggerKind>();
  const [query, setQuery] = useState("");
  const [entityId, setEntityId] = useState("");
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // A webhook's secret is shown once, when it is made or rotated.
  const [shown, setShown] = useState<{ id: string; secret: string }>();

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await work();
      await qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  function create(e: FormEvent) {
    e.preventDefault();
    if (!adding) return;
    const body =
      adding === "webhook"
        ? { kind: adding }
        : adding === "gmail"
          ? { kind: adding, query: query.trim() }
          : { kind: adding, entityId: entityId.trim(), ...(to.trim() ? { to: to.trim() } : {}) };
    void run(async () => {
      const made = await call<{ trigger: Trigger; secret?: string }>(base, "POST", body);
      if (made.secret) setShown({ id: made.trigger.id, secret: made.secret });
      setAdding(undefined);
      setQuery("");
      setEntityId("");
      setTo("");
    });
  }
  const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => {});

  return (
    <section aria-label={t("triggers.title")} className="space-y-3 text-sm">
      <p className="text-xs text-muted-foreground">
        {t("triggers.intro")} {t(paused ? "triggers.paused" : "triggers.outside")}
      </p>
      {triggers.isError && (
        <p role="alert" className="text-destructive">
          {errorMessage(triggers.error)}
        </p>
      )}
      {triggers.isSuccess && rows.length === 0 && <Empty>{t("triggers.empty")}</Empty>}
      <ul className="space-y-2">
        {rows.map((trigger) => (
          <li key={trigger.id} className="min-w-0 space-y-2 rounded-md border bg-card p-3">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="font-medium">{t(KIND_KEY[trigger.kind])}</strong>
              <Badge tone={STATUS[trigger.status].tone}>{t(STATUS[trigger.status].labelKey)}</Badge>
              <span className="min-w-0 break-words text-xs text-muted-foreground">
                {describe(trigger)}
              </span>
            </div>
            {trigger.statusReason && (
              <p role="status" className="text-xs text-muted-foreground">
                {trigger.statusReason}
              </p>
            )}
            {trigger.kind === "webhook" && (
              <p className="break-all text-xs text-muted-foreground">
                <Trans
                  t={t}
                  i18nKey="triggers.address"
                  values={{ url: webhookUrl(trigger.id) }}
                  components={{ code: <code /> }}
                />
              </p>
            )}
            {shown?.id === trigger.id && (
              <div className="space-y-1 rounded-md border border-warn/40 bg-warn/5 p-2 text-xs">
                <p>{t("triggers.copyNow")}</p>
                <pre className="overflow-x-auto whitespace-pre-wrap break-all">
                  {curlExample(trigger.id, shown.secret)}
                </pre>
                <div className="flex gap-2">
                  <Button size="xs" variant="outline" onClick={() => copy(shown.secret)}>
                    {t("triggers.copySecret")}
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setShown(undefined)}>
                    {t("triggers.copied")}
                  </Button>
                </div>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await call(`${base}/${trigger.id}`, "PUT", {
                      status: trigger.status === "active" ? "paused" : "active",
                    });
                  })
                }
              >
                {t(trigger.status === "active" ? "triggers.pause" : "triggers.turnOn")}
              </Button>
              {trigger.kind === "webhook" && (
                <ConfirmButton
                  label={t("triggers.newSecret")}
                  question={t("triggers.newSecretQuestion")}
                  confirmLabel={t("triggers.makeSecret")}
                  size="xs"
                  onConfirm={() =>
                    run(async () => {
                      const r = await call<{ secret: string }>(
                        `${base}/${trigger.id}/rotate`,
                        "POST",
                      );
                      setShown({ id: trigger.id, secret: r.secret });
                    })
                  }
                />
              )}
              <ConfirmButton
                label={t("common:delete")}
                question={t("triggers.deleteQuestion")}
                confirmLabel={t("common:delete")}
                size="xs"
                onConfirm={() =>
                  run(async () => {
                    await call(`${base}/${trigger.id}`, "DELETE");
                  })
                }
              />
            </div>
          </li>
        ))}
        {triggers.hasNextPage && (
          <LoadMore
            as="li"
            hasMore
            loading={triggers.isFetchingNextPage}
            onMore={() => void triggers.fetchNextPage()}
          />
        )}
      </ul>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div role="group" aria-label={t("triggers.addGroup")} className="flex flex-wrap gap-1">
        {(["webhook", "gmail", "home_assistant"] as const).map((k) => (
          <Button
            key={k}
            size="xs"
            variant={adding === k ? "secondary" : "outline"}
            aria-pressed={adding === k}
            onClick={() => setAdding(adding === k ? undefined : k)}
          >
            {t("triggers.addKind", { kind: t(KIND_KEY[k]) })}
          </Button>
        ))}
      </div>
      {adding && (
        <form onSubmit={create} className="space-y-2">
          {adding === "gmail" && (
            <Input
              title={t("triggers.gmailSearch")}
              // Not translated: a sample of Gmail's own search syntax.
              placeholder="from:billing@example.com"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              required
              maxLength={200}
            />
          )}
          {adding === "home_assistant" && (
            <>
              <Input
                title={t("triggers.entity")}
                // Not translated: a sample Home Assistant entity id.
                placeholder="light.kitchen"
                value={entityId}
                onChange={(e) => setEntityId(e.target.value)}
                required
                maxLength={129}
              />
              <Input
                title={t("triggers.onlyWhen")}
                // Not translated: a sample Home Assistant state value.
                placeholder="on"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                maxLength={50}
              />
            </>
          )}
          {adding === "webhook" && (
            <p className="text-xs text-muted-foreground">{t("triggers.webhookHint")}</p>
          )}
          <Button size="sm" type="submit" disabled={busy}>
            {t(busy ? "triggers.adding" : "triggers.add")}
          </Button>
        </form>
      )}
    </section>
  );
}
