import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";

import { BotAvatar } from "@/components/bot-avatar";
import { LoadMore } from "@/components/load-more";
import { flatItems } from "@/lib/page";
import { Button, Input } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { Alert } from "@g4rcez/components/alert";
import { errorMessage } from "../chat/chat-client";
import { Badge, Choice, Empty, Loading } from "../shared/ui";
import { grokQueries, marketplaceSource, type GrokListItem } from "./grok-api";

/**
 * The Grok Bot marketplace as a starting point for a new bot: a searchable catalog, a box for a bot's link, and beside it what the
 * chosen bot holds. Every filter and the pick come from the address (props), so Back and a shared link show the same view.
 */

function CategoryChips({
  categories,
  value,
  onChange,
}: {
  categories: string[];
  value: string;
  onChange: (c: string) => void;
}) {
  const { t } = useTranslation(["bots"]);
  return (
    <div role="group" aria-label={t("grok.category")} className="flex flex-wrap gap-1.5">
      {["", ...categories].map((c) => (
        <button
          key={c || "all"}
          type="button"
          aria-pressed={value === c}
          onClick={() => onChange(c)}
          className={`rounded-full border px-3 py-1 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring ${value === c ? "border-primary bg-primary/10 text-foreground" : "text-muted-foreground hover:border-foreground/25"}`}
        >
          {c || t("grok.all")}
        </button>
      ))}
    </div>
  );
}

function PasteLink({ onOpen }: { onOpen: (id: string) => void }) {
  const { t } = useTranslation(["bots"]);
  const [problem, setProblem] = useState<string>();
  // Read when the form is sent, so the box holds its own text and nothing here mirrors it.
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const value = String(new FormData(e.currentTarget).get("link") ?? "");
    const source = marketplaceSource(value);
    if (!source)
      return setProblem(
        value.trim() ? t("grok.notALink", { lt: "<", gt: ">" }) : t("grok.pasteFirst"),
      );
    setProblem(undefined);
    // The page's own id is the last part of its address; a bare id is already one.
    onOpen(source.replace(/\/+$/, "").split("/").pop()!);
  }
  return (
    <form onSubmit={submit} className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <Input
          title={t("grok.haveLink")}
          name="link"
          container="min-w-64 flex-1"
          required={false}
          autoComplete="off"
          // Not translated: an example address.
          placeholder="https://x.ai/bot/marketplace/bots/…"
        />
        <Button type="submit" size="sm" variant="outline">
          {t("grok.open")}
        </Button>
      </div>
      {problem && (
        <p role="alert" className="text-xs text-danger">
          {problem}
        </p>
      )}
    </form>
  );
}

export function GrokCatalog({
  q,
  category,
  picked,
  onQuery,
  onCategory,
  onPick,
}: {
  q: string;
  category: string;
  picked: string | undefined;
  onQuery: (q: string) => void;
  onCategory: (c: string) => void;
  onPick: (id: string) => void;
}) {
  const { t } = useTranslation(["bots"]);
  const list = useInfiniteQuery(grokQueries.list(q, category));
  const shown = flatItems<GrokListItem>(list.data);
  const named = useInfiniteQuery(grokQueries.categories());
  const categories = flatItems<string>(named.data);
  return (
    <div className="space-y-5">
      <PasteLink onOpen={onPick} />
      <div className="space-y-3">
        <Input
          title={t("grok.search")}
          hiddenLabel
          required={false}
          container="max-w-md"
          value={q}
          onChange={(e) => onQuery(e.target.value)}
          placeholder={t("grok.searchPlaceholder")}
        />
        {categories.length > 0 && (
          <CategoryChips categories={categories} value={category} onChange={onCategory} />
        )}
        {named.hasNextPage && (
          <LoadMore
            hasMore
            loading={named.isFetchingNextPage}
            onMore={() => void named.fetchNextPage()}
          />
        )}
      </div>
      {list.isPending && <Loading />}
      {list.isError && (
        <Alert theme="danger">{errorMessage(list.error, t("grok.unreadable"))}</Alert>
      )}
      {list.data && shown.length === 0 && !list.hasNextPage && <Empty>{t("grok.noMatch")}</Empty>}
      {shown.length > 0 && (
        <div
          role="radiogroup"
          aria-label={t("grok.marketplace")}
          className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-3"
        >
          {shown.map((b) => (
            <CatalogCard key={b.id} bot={b} checked={picked === b.id} onPick={onPick} />
          ))}
        </div>
      )}
      {list.hasNextPage && (
        <LoadMore
          hasMore
          loading={list.isFetchingNextPage}
          onMore={() => void list.fetchNextPage()}
        />
      )}
    </div>
  );
}

function CatalogCard({
  bot,
  checked,
  onPick,
}: {
  bot: GrokListItem;
  checked: boolean;
  onPick: (id: string) => void;
}) {
  const { t } = useTranslation(["bots"]);
  return (
    <Choice
      name="grok"
      value={bot.id}
      checked={checked}
      onSelect={onPick}
      title={bot.name}
      art={
        <BotAvatar bot={{ id: bot.id, avatar: bot.avatar }} size={44} square className="shrink-0" />
      }
    >
      <span className="line-clamp-3 text-pretty">{bot.summary}</span>
      <span className="mt-1.5 block text-xs text-muted-foreground">
        {t("grok.by", { creator: bot.creatorName || t("unknownCreator") })}
      </span>
    </Choice>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2">
      <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

/** What the chosen bot holds, and the one way on: have the person's Chief adapt it into a draft to review. Creates nothing. */
export function GrokPreviewPanel({
  id,
  busy,
  onAdapt,
}: {
  id: string;
  busy: boolean;
  onAdapt: (id: string) => void;
}) {
  const { t } = useTranslation(["bots"]);
  const preview = useQuery(grokQueries.preview(id));
  if (preview.isPending)
    return (
      <aside aria-label={t("grok.chosen")} className="lg:sticky lg:top-8 lg:self-start">
        <Loading />
      </aside>
    );
  if (preview.isError)
    return (
      <aside aria-label={t("grok.chosen")} className="lg:sticky lg:top-8 lg:self-start">
        <Alert theme="danger">{errorMessage(preview.error, t("grok.botUnreadable"))}</Alert>
      </aside>
    );
  const p = preview.data;
  return (
    <aside aria-label={t("grok.chosen")} className="lg:sticky lg:top-8 lg:self-start">
      <section
        aria-label={t("grok.fromMarketplace", { name: p.name })}
        className="space-y-5 rounded-lg border bg-card p-5 text-sm"
      >
        <header className="flex items-start gap-3">
          <BotAvatar bot={{ id: p.id, avatar: p.avatar }} size={48} square className="shrink-0" />
          <div className="min-w-0">
            <h2 className="text-base font-semibold leading-tight">{p.name}</h2>
            <p className="text-xs text-muted-foreground">
              {t("grok.by", { creator: p.creatorName || t("unknownCreator") })}
            </p>
            <p className="mt-1.5 line-clamp-6 text-pretty text-muted-foreground">{p.description}</p>
          </div>
        </header>

        <div className="flex flex-col gap-2">
          <Button type="button" disabled={busy} onClick={() => onAdapt(p.id)}>
            {busy ? t("grok.adapting") : t("grok.adapt")}
          </Button>
          <p className="text-xs text-muted-foreground">{t("grok.adaptHint")}</p>
        </div>

        {p.skills.length > 0 && (
          <Section title={t("grok.skills", { number: p.skills.length })}>
            <ul className="space-y-1.5">
              {p.skills.map((s) => (
                <li key={s.name}>
                  <span className="font-medium">{s.name}</span>
                  <span className="block text-xs text-muted-foreground">{s.description}</span>
                </li>
              ))}
            </ul>
          </Section>
        )}
        {p.memories.length > 0 && (
          <Section title={t("grok.startingNotes")}>
            <p className="text-muted-foreground">{t("grok.facts", { count: p.memories.length })}</p>
          </Section>
        )}
        {p.routines.length > 0 && (
          <Section title={t("grok.scheduledRuns")}>
            <ul className="space-y-1.5">
              {p.routines.map((r) => (
                <li key={r.name}>
                  <span className="font-medium">{r.name}</span>
                  <span className="block text-xs text-muted-foreground">{r.schedule}</span>
                </li>
              ))}
            </ul>
          </Section>
        )}
        {p.integrations.length > 0 && (
          <Section title={t("grok.needs")}>
            <ul className="space-y-1.5">
              {p.integrations.map((i) => (
                <li key={i.name} className="flex items-center justify-between gap-2">
                  <span>{i.name}</span>
                  {i.pluginId ? (
                    <Badge tone="success">{t("grok.hasPlugin")}</Badge>
                  ) : (
                    <Badge>{t("noEquivalent")}</Badge>
                  )}
                </li>
              ))}
            </ul>
          </Section>
        )}
        <p className="text-xs text-muted-foreground">
          <a
            href={p.url}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2"
          >
            {t("grok.see")}
          </a>
        </p>
      </section>
    </aside>
  );
}
