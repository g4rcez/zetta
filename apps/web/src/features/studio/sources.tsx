import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { LoadMore } from "@/components/load-more";
import { Button, Input, Select } from "@/components/ui";
import { t, useTranslation } from "@/i18n";
import { flatItems, pageInfiniteOptions } from "@/lib/page";

import { call, errorMessage, sendSealed } from "../chat/chat-client";
import { Empty, list, listItem, Panel } from "../shared/ui";
import { useLoadError } from "./studio-queries";
import { formText } from "../shared/form-data";

type Source = {
  id: string;
  kind: "rss" | "web" | "email" | "x";
  url: string;
  label: string;
  lastStatus: "ok" | "failed" | "blocked" | null;
  lastFetchedAt: string | null;
};
type Briefing = { parts: { label: string; status: string }[]; prompt: string; gaps: string[] };

/** `name` and `help` with words are getters: they are read in the language shown, so read them while rendering. */
export const MAIL_PRESETS = [
  {
    id: "gmail",
    name: "Gmail",
    host: "imap.gmail.com",
    get help() {
      return t("studio:mailPreset.gmail");
    },
  },
  {
    id: "outlook",
    name: "Outlook / Microsoft 365",
    host: "outlook.office365.com",
    get help() {
      return t("studio:mailPreset.outlook");
    },
  },
  {
    id: "icloud",
    name: "iCloud Mail",
    host: "imap.mail.me.com",
    get help() {
      return t("studio:mailPreset.icloud");
    },
  },
  {
    id: "yahoo",
    name: "Yahoo Mail",
    host: "imap.mail.yahoo.com",
    get help() {
      return t("studio:mailPreset.yahoo");
    },
  },
  {
    id: "custom",
    get name() {
      return t("studio:mailPreset.customName");
    },
    host: "",
    get help() {
      return t("studio:mailPreset.custom");
    },
  },
] as const;

/** Sources you follow: public feeds and pages, plus your own mailbox (IMAP) and X. Used by "Read my sources" workflow steps. */
export function Sources({ onError }: { onError: (m: string) => void }) {
  const { t } = useTranslation(["studio", "common"]);
  const qc = useQueryClient();
  const saved = useInfiniteQuery(pageInfiniteOptions<Source>(["sources"], "/api/sources"));
  useLoadError(saved.error, onError);
  const rows = saved.data && flatItems(saved.data);
  const reload = () => qc.invalidateQueries({ queryKey: ["sources"] });
  const [briefing, setBriefing] = useState<Briefing>();
  const [kind, setKind] = useState<"rss" | "web" | "email" | "x">("rss");
  const [preset, setPreset] = useState<(typeof MAIL_PRESETS)[number]["id"]>("gmail");
  const mail = MAIL_PRESETS.find((p) => p.id === preset)!;
  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    try {
      if (kind === "email" || kind === "x") {
        // The secret goes straight into the sealed connections store; the source keeps only a reference to it.
        const provider = kind;
        const label = formText(f, "label");
        const { connection } = await sendSealed(
          `connection.create:${provider}`,
          { secret: formText(f, "secret") },
          (sealed) =>
            call<{ connection: { id: string } }>("/api/connections", "POST", {
              provider,
              // Not translated: "X" is the product's name.
              label:
                provider === "email" ? t("sources.mailboxConnection", { label }) : `${label} (X)`,
              sealed,
            }),
        );
        void qc.invalidateQueries({ queryKey: ["connections"] });
        if (kind === "email")
          await call("/api/sources", "POST", {
            kind,
            label,
            connectionId: connection.id,
            host: preset === "custom" ? formText(f, "host") : mail.host,
            user: formText(f, "user"),
            mailbox: String(f.get("mailbox") || "INBOX"),
          });
        else
          await call("/api/sources", "POST", {
            kind,
            label,
            connectionId: connection.id,
            mode: formText(f, "mode"),
            value: formText(f, "value"),
          });
      } else await call("/api/sources", "POST", { kind, url: f.get("url"), label: f.get("label") });
      form.reset();
      void reload();
    } catch (x) {
      onError(errorMessage(x));
    }
  }
  return (
    <Panel
      title={t("sources.title")}
      label={t("sources.region")}
      description={t("sources.description")}
    >
      <form
        onSubmit={(e) => void add(e)}
        className="grid gap-2 sm:grid-cols-2"
        aria-label={t("sources.form")}
      >
        <Select
          title={t("sources.type")}
          required={false}
          value={kind}
          onChange={(e) => setKind(e.target.value as typeof kind)}
          options={[
            { value: "rss", label: t("sources.typeFeed") },
            { value: "web", label: t("sources.typeWeb") },
            { value: "email", label: t("sources.typeEmail") },
            { value: "x", label: t("sources.typeX") },
          ]}
        />
        <Input title={t("sources.name")} name="label" required maxLength={100} />
        {(kind === "rss" || kind === "web") && (
          <Input
            title={t("sources.address")}
            container="sm:col-span-2"
            name="url"
            type="url"
            required
            // Not translated: a sample address.
            placeholder="https://example.com/feed"
          />
        )}
        {kind === "email" && (
          <>
            <Select
              title={t("sources.provider")}
              required={false}
              value={preset}
              onChange={(e) => setPreset(e.target.value as typeof preset)}
              options={MAIL_PRESETS.map((p) => ({ value: p.id, label: p.name }))}
            />
            {preset === "custom" ? (
              <Input
                title={t("sources.imapHost")}
                name="host"
                required
                // Not translated: a sample host name.
                placeholder="imap.example.com"
              />
            ) : (
              <Input title={t("sources.imapHost")} value={mail.host} readOnly />
            )}
            <Input
              title={t("sources.email")}
              name="user"
              type="email"
              required
              placeholder={t("sources.emailPlaceholder")}
              autoComplete="off"
            />
            <Input
              title={t("sources.mailbox")}
              name="mailbox"
              placeholder={t("sources.mailboxPlaceholder")}
            />
            <Input
              title={t("sources.appPassword")}
              container="sm:col-span-2"
              name="secret"
              type="password"
              required
              autoComplete="new-password"
            />
            <p className="text-xs text-muted-foreground sm:col-span-2">{mail.help}</p>
          </>
        )}
        {kind === "x" && (
          <>
            <Select
              title={t("sources.follow")}
              required={false}
              name="mode"
              options={[
                { value: "user", label: t("sources.userPosts") },
                { value: "search", label: t("sources.searchQuery") },
              ]}
            />
            <Input
              title={t("sources.handle")}
              name="value"
              required
              placeholder={t("sources.handlePlaceholder")}
            />
            <Input
              title={t("sources.xToken")}
              container="sm:col-span-2"
              name="secret"
              type="password"
              required
              autoComplete="new-password"
            />
            <p className="text-xs text-muted-foreground sm:col-span-2">{t("sources.xHelp")}</p>
          </>
        )}
        <Button size="sm" type="submit" className="justify-self-start">
          {t("sources.add")}
        </Button>
      </form>
      {rows?.length === 0 && <Empty>{t("sources.empty")}</Empty>}
      <ul className={list}>
        {rows?.map((s) => (
          <li key={s.id} className={`${listItem} flex items-center justify-between gap-2`}>
            <span className="min-w-0 truncate">
              {s.label}{" "}
              <span className="text-muted-foreground">
                ·{" "}
                {s.kind === "rss"
                  ? t("sources.kind.rss")
                  : s.kind === "web"
                    ? t("sources.kind.web")
                    : s.kind === "email"
                      ? t("sources.kind.email")
                      : // Not translated: the product's name.
                        "X"}{" "}
                ·{" "}
                {s.lastStatus
                  ? s.lastStatus === "ok"
                    ? t("sources.readFine")
                    : s.lastStatus === "blocked"
                      ? t("sources.blocked")
                      : t("sources.readFailed")
                  : t("sources.notRead")}
              </span>
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void call(`/api/sources/${s.id}`, "DELETE").then(reload, (x) =>
                  onError(errorMessage(x)),
                )
              }
            >
              {t("common:remove")}
            </Button>
          </li>
        ))}
        <LoadMore
          as="li"
          hasMore={saved.hasNextPage}
          loading={saved.isFetchingNextPage}
          onMore={() => void saved.fetchNextPage()}
        />
      </ul>
      <Button
        size="sm"
        variant="outline"
        onClick={() =>
          void call<Briefing>("/api/sources/briefing", "POST", {}).then(setBriefing, (x) =>
            onError(errorMessage(x)),
          )
        }
      >
        {t("sources.preview")}
      </Button>
      {briefing && (
        <div role="status" className="rounded bg-muted p-2 text-xs">
          <p>
            {briefing.gaps.length
              ? t("sources.gaps", { names: briefing.gaps.join(", ") })
              : t("sources.allRead")}
          </p>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap">
            {briefing.prompt.slice(0, 2000)}
          </pre>
        </div>
      )}
    </Panel>
  );
}
