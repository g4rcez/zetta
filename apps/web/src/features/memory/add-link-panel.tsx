import { useState } from "react";

import { Button, Input, Select } from "@/components/ui";
import { Trans, useTranslation } from "@/i18n";
import { cn } from "@zetta/ui/lib/utils";
import { RELATION_KEY, type Relation } from "./memory-api";
import { RELATIONS, formatLink } from "./memory-links";
import { useMemoryCandidates } from "./use-memory-index";

/** Links the item to another one: pick the item and the kind of link, and the `[[…]]` line is added to the content when saved. */
export function AddLinkPanel({
  self,
  linked,
  onAdd,
  onClose,
}: {
  self: string;
  /** Slugs the item already links to with this relation are offered once. */
  linked: ReadonlySet<string>;
  onAdd: (relation: Relation, slug: string) => Promise<void> | void;
  onClose: () => void;
}) {
  const { t } = useTranslation(["memory", "common"]);
  const [query, setQuery] = useState("");
  const [slug, setSlug] = useState<string>();
  const [relation, setRelation] = useState<Relation>("related");
  const { found: candidates } = useMemoryCandidates(query, self, linked);
  return (
    <section aria-label={t("general.addLink")} className="space-y-3 rounded-xl border bg-card p-5">
      <h2 className="text-sm font-medium">{t("general.addLink")}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          title={t("addLink.find")}
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
            setSlug(undefined);
          }}
          placeholder={t("addLink.findPlaceholder")}
        />
        <Select
          title={t("general.kindOfLink")}
          required={false}
          value={relation}
          onChange={(e) => setRelation(e.target.value as Relation)}
          options={RELATIONS.map((r) => ({ value: r, label: t(RELATION_KEY[r]) }))}
        />
      </div>
      <ul
        role="listbox"
        aria-label={t("addLink.list")}
        className="max-h-56 space-y-1 overflow-y-auto"
      >
        {candidates.length === 0 && (
          <li className="text-sm text-muted-foreground">{t("addLink.empty")}</li>
        )}
        {candidates.map((i) => (
          <li key={i.id} role="option" aria-selected={slug === i.slug}>
            <button
              type="button"
              onClick={() => setSlug(i.slug)}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm",
                slug === i.slug ? "bg-accent text-accent-foreground" : "hover:bg-muted",
              )}
            >
              <span className="truncate">{i.title}</span>
              <span className="shrink-0 font-mono text-xs text-muted-foreground">{i.slug}</span>
            </button>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        {slug ? (
          <Trans
            t={t}
            i18nKey="addLink.preview"
            values={{ link: formatLink(relation, slug) }}
            components={{ code: <code /> }}
          />
        ) : (
          t("addLink.pick")
        )}
      </p>
      <div className="flex gap-2">
        <Button size="sm" disabled={!slug} onClick={() => slug && void onAdd(relation, slug)}>
          {t("general.addLink")}
        </Button>
        <Button size="sm" variant="outline" onClick={onClose}>
          {t("common:cancel")}
        </Button>
      </div>
    </section>
  );
}
