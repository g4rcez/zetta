import { Link } from "@tanstack/react-router";
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useState } from "react";

import { PickerPages } from "@/components/picker-pages";
import { Button, Select } from "@/components/ui";
import { useTranslation } from "@/i18n";
import { flatItems } from "@/lib/page";
import { useDebounced } from "../search/use-debounced";
import { formatSize } from "../artifacts/artifacts-api";
import { errorMessage, type Bot } from "../chat/chat-client";
import { Badge } from "../shared/ui";
import { skillsApi, skillsQueries, type SkillOverviewRow } from "./skills-api";

const SOURCE = {
  library: { labelKey: "skills:bot.fromLibrary", tone: "info" },
  bot: { labelKey: "skills:bot.forThisBot", tone: "neutral" },
  builtin: { labelKey: "skills:bot.builtIn", tone: "neutral" },
  host: { labelKey: "skills:bot.fromServer", tone: "neutral" },
} as const satisfies Record<
  SkillOverviewRow["source"],
  { labelKey: string; tone: "neutral" | "info" }
>;

/**
 * Every skill one bot has, from every place, with its size, what hides what, and (Hermes) how much of its prompt budget they use.
 * A library skill can be taken away or added here; the others are edited where they live (the section above, or the server).
 */
export function BotSkills({ bot }: { bot: Bot }) {
  const { t } = useTranslation(["skills"]);
  const qc = useQueryClient();
  const overview = useQuery(skillsQueries.overview(bot.id));
  // What can still be added, searched and paged by the server.
  const [find, setFind] = useState("");
  const q = useDebounced(find.trim(), 250);
  const library = useInfiniteQuery({
    ...skillsQueries.list("mine", { find: q || undefined, without: bot.id }),
    placeholderData: keepPreviousData,
  });
  // Kept with its name: a later search may not list the one chosen.
  const [adding, setAdding] = useState<{ id: string; name: string }>();
  const [error, setError] = useState<string>();
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["skills", "overview", bot.id] }),
      qc.invalidateQueries({ queryKey: ["skills", "list"] }),
    ]);
  const act = async (work: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await work();
      await refresh();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  if (overview.isPending)
    return <p className="text-xs text-muted-foreground">{t("bot.loading")}</p>;
  if (overview.error || !overview.data)
    return (
      <p role="alert" className="text-sm text-destructive">
        {errorMessage(overview.error)}
      </p>
    );
  const { budget, skills } = overview.data;
  const available = flatItems(library.data);
  const options =
    adding && !available.some((s) => s.id === adding.id) ? [adding, ...available] : available;
  const pct = budget ? Math.min(100, Math.round((budget.used / budget.limit) * 100)) : 0;
  return (
    <section aria-label={t("bot.label")} className="space-y-3">
      <h4 className="font-medium">{t("bot.title", { name: bot.name })}</h4>
      {budget && (
        <div className="space-y-1">
          <div
            role="meter"
            aria-label={t("bot.budget")}
            aria-valuemin={0}
            aria-valuemax={budget.limit}
            aria-valuenow={budget.used}
            className="h-2 overflow-hidden rounded-full bg-muted"
          >
            <div
              className={`h-full ${budget.dropped ? "bg-destructive" : "bg-primary"}`}
              style={{ width: `${pct}%` }}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t("bot.budgetUsed", {
              used: formatSize(budget.used),
              limit: formatSize(budget.limit),
            })}
            {budget.dropped > 0 && ` ${t("bot.dropped", { count: budget.dropped })}`}
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {skills.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("bot.none")}</p>
      ) : (
        <ul className="divide-y overflow-hidden rounded-lg border bg-card">
          {skills.map((s) => (
            <li
              key={`${s.source}:${s.name}`}
              className="flex min-w-0 flex-wrap items-start justify-between gap-2 px-3 py-2"
            >
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{s.name}</span>
                  <Badge tone={SOURCE[s.source].tone}>{t(SOURCE[s.source].labelKey)}</Badge>
                  {s.bytes !== null && (
                    <span className="text-xs text-muted-foreground">{formatSize(s.bytes)}</span>
                  )}
                </p>
                <p className="text-xs text-muted-foreground">{s.description}</p>
                {s.hiddenBy && <p className="text-xs text-warn">{t("bot.hidden")}</p>}
                {s.unusable && <p className="text-xs text-destructive">{t("bot.unusable")}</p>}
                {s.fits === false && !s.hiddenBy && !s.unusable && (
                  <p className="text-xs text-destructive">{t("bot.leftOut")}</p>
                )}
              </div>
              {s.skillId && (
                <div className="flex items-center gap-2">
                  <Link to="/skills" search={{ find: s.name }} className="text-xs underline">
                    {t("bot.open")}
                  </Link>
                  <Button
                    size="sm"
                    variant="outline"
                    type="button"
                    onClick={() =>
                      void act(() =>
                        skillsApi.bulk({
                          action: "detach",
                          skillIds: [s.skillId!],
                          botIds: [bot.id],
                        }),
                      )
                    }
                  >
                    {t("bot.takeAway")}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {(options.length > 0 || find !== "") && (
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!adding) return;
            void act(async () => {
              const r = await skillsApi.bulk({
                action: "attach",
                skillIds: [adding.id],
                botIds: [bot.id],
              });
              if (r.skippedBots.length) throw new Error(t("bot.full"));
              setAdding(undefined);
            });
          }}
        >
          <div className="min-w-0 flex-1">
            <Select
              title={t("bot.add")}
              required={false}
              value={adding?.id ?? ""}
              onChange={(e) => setAdding(options.find((s) => s.id === e.target.value))}
              options={[
                { value: "", label: t("bot.choose") },
                ...options.map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
            <PickerPages
              label={t("bot.search")}
              q={find}
              onSearch={setFind}
              long={library.hasNextPage || (library.data?.pages.length ?? 0) > 1}
              hasMore={library.hasNextPage && !library.isPlaceholderData}
              loadingMore={library.isFetchingNextPage}
              more={() => void library.fetchNextPage()}
            />
          </div>
          <Button size="sm" type="submit" disabled={!adding}>
            {t("bot.addButton")}
          </Button>
        </form>
      )}
    </section>
  );
}
